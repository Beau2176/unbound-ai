"use strict";

const express = require("express");
const crypto = require("crypto");
const { BASE_INDIVIDUAL_MONTHLY_CENTS, listCompanyBundles, normalizeCompanyBundle } = require("./pricing");
const { getBillingGatewayStatus } = require("../billing/gateway");
const { getSegpayConfig } = require("../billing/providers/segpay");

function getCompanyPricing({ env = process.env } = {}) {
  const gateway = getBillingGatewayStatus(env);
  const segpay = getSegpayConfig(env);
  const sharedCheckoutReady = gateway.provider === "segpay" && gateway.configured;
  const bundles = listCompanyBundles()
    .filter((bundle) => bundle.seats > 1)
    .map((bundle) => ({
      ...bundle,
      checkoutAvailable: Boolean(sharedCheckoutReady && segpay.companyBundles[bundle.id]?.configured)
    }));
  return {
    individualMonthlyCents: BASE_INDIVIDUAL_MONTHLY_CENTS,
    companyCheckoutAvailable: bundles.some((bundle) => bundle.checkoutAvailable),
    bundles
  };
}

function cleanName(value, max = 120) {
  return String(value || "").trim().replace(/[\u0000-\u001f\u007f]/g, "").slice(0, max);
}

function validUuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value || ""));
}

function inviteTokenHash(token) {
  return crypto.createHash("sha256").update(String(token || ""), "utf8").digest("hex");
}

function publicWorkspace(row) {
  return {
    id: String(row.id),
    name: row.name,
    seatBundle: Number(row.seat_bundle),
    status: row.status,
    role: row.role || "member",
    monthlyAmountCents: Number(row.monthly_amount_cents),
    currency: "USD",
    interval: "month",
    createdAt: row.created_at
  };
}

function createCompanyWorkspaceRouter({ getPool, startCheckout, makeBillingSubject, requireSignedIn, startPortal, publicOrigin = "" } = {}) {
  if (typeof getPool !== "function") throw new Error("Company workspace routes require a database pool provider.");
  if (typeof requireSignedIn !== "function") throw new Error("Company workspace routes require signed-in account middleware.");
  const router = express.Router();

  router.get("/pricing", (_req, res) => res.json(getCompanyPricing()));

  router.use(requireSignedIn);

  router.get("/workspaces", async (req, res) => {
    try {
      const result = await getPool().query(
        `SELECT w.id, w.name, w.seat_bundle, w.status, w.monthly_amount_cents,
                w.created_at, m.role
           FROM company_workspace_members m
           JOIN company_workspaces w ON w.id = m.workspace_id
          WHERE m.user_id = $1 AND m.status = 'active'
          ORDER BY w.created_at DESC`,
        [req.user.id]
      );
      return res.json({ workspaces: result.rows.map(publicWorkspace) });
    } catch (error) {
      console.error("UNBOUND COMPANY WORKSPACE LIST ERROR:", error);
      return res.status(500).json({ error: "Could not load company workspaces." });
    }
  });

  router.post("/checkout", async (req, res) => {
    const name = cleanName(req.body?.name);
    const bundle = normalizeCompanyBundle(req.body?.bundle);
    if (!name || !bundle || bundle.seats < 5) {
      return res.status(400).json({ error: "Enter a workspace name and choose a listed seat bundle." });
    }
    const workspaceId = crypto.randomUUID();
    const subject = makeBillingSubject(`company:${workspaceId}`);
    const pool = getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO company_workspaces (id, owner_user_id, name, seat_bundle, monthly_amount_cents, status)
         VALUES ($1::uuid, $2, $3, $4, $5, 'incomplete')`,
        [workspaceId, req.user.id, name, bundle.seats, bundle.totalCents]
      );
      await client.query(
        `INSERT INTO company_workspace_members (workspace_id, user_id, role, status, added_by_user_id)
         VALUES ($1::uuid, $2, 'owner', 'active', $2)`,
        [workspaceId, req.user.id]
      );
      const checkout = await startCheckout({
        subject,
        email: req.user.email,
        bundleId: bundle.id,
        successUrl: publicOrigin ? `${publicOrigin}/company.html?checkout=success` : null,
        cancelUrl: publicOrigin ? `${publicOrigin}/company.html?checkout=cancelled` : null,
        requestId: req.requestId || null
      });
      await client.query(
        `INSERT INTO company_workspace_subscriptions (
           workspace_id, provider, billing_subject_hash, status, bundle_id, seat_bundle,
           monthly_amount_cents, created_at, updated_at
         ) VALUES ($1::uuid, $2, $3, 'incomplete', $4, $5, $6, NOW(), NOW())`,
        [workspaceId, checkout.provider, subject, bundle.id, bundle.seats, bundle.totalCents]
      );
      await client.query("COMMIT");
      return res.status(201).json({
        workspace: {
          id: workspaceId,
          name,
          status: "incomplete",
          seatBundle: bundle.seats,
          monthlyAmountCents: bundle.totalCents
        },
        checkout: { provider: checkout.provider, checkoutUrl: checkout.checkoutUrl, expiresAt: checkout.expiresAt }
      });
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch (_) {}
      try { await pool.query("DELETE FROM company_workspaces WHERE id = $1::uuid AND owner_user_id = $2", [workspaceId, req.user.id]); } catch (_) {}
      if (String(error?.code || "").startsWith("BILLING_")) {
        return res.status(Number(error.statusCode) || 503).json({ error: error.publicMessage || "Company checkout is not configured yet.", code: error.code });
      }
      console.error("UNBOUND COMPANY CHECKOUT ERROR:", error);
      return res.status(500).json({ error: "Could not start company checkout." });
    } finally {
      client.release();
    }
  });

  router.get("/workspaces/:id", async (req, res) => {
    if (!validUuid(req.params.id)) return res.status(400).json({ error: "Invalid workspace ID." });
    try {
      const workspace = await getPool().query(
        `SELECT w.id, w.name, w.seat_bundle, w.status, w.monthly_amount_cents, w.created_at, m.role
           FROM company_workspaces w
           JOIN company_workspace_members m ON m.workspace_id = w.id
          WHERE w.id = $1::uuid AND m.user_id = $2 AND m.status = 'active'
          LIMIT 1`,
        [req.params.id, req.user.id]
      );
      if (!workspace.rows[0]) return res.status(404).json({ error: "Workspace not found." });
      const [members, invites, conversations] = await Promise.all([
        getPool().query(
          `SELECT u.id, u.email, u.display_name, m.role, m.joined_at
             FROM company_workspace_members m JOIN users u ON u.id = m.user_id
            WHERE m.workspace_id = $1::uuid AND m.status = 'active'
            ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, u.email`,
          [req.params.id]
        ),
        getPool().query(
          `SELECT id, email, role, expires_at, created_at
             FROM company_workspace_invites
            WHERE workspace_id = $1::uuid AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > NOW()
            ORDER BY created_at DESC`,
          [req.params.id]
        ),
        getPool().query(
          `SELECT c.id, c.title, c.created_at, c.updated_at,
                  COUNT(m.id)::int AS message_count,
                  COALESCE(MAX(m.content) FILTER (WHERE m.id = (SELECT MAX(m2.id) FROM conversation_messages m2 WHERE m2.conversation_id = c.id)), '') AS preview
             FROM conversations c LEFT JOIN conversation_messages m ON m.conversation_id = c.id
            WHERE c.company_workspace_id = $1::uuid
            GROUP BY c.id ORDER BY c.updated_at DESC LIMIT 100`,
          [req.params.id]
        )
      ]);
      return res.json({
        workspace: publicWorkspace(workspace.rows[0]),
        members: members.rows.map((row) => ({ id: String(row.id), email: row.email, displayName: row.display_name, role: row.role, joinedAt: row.joined_at })),
        invites: invites.rows.map((row) => ({ id: String(row.id), email: row.email, role: row.role, expiresAt: row.expires_at, createdAt: row.created_at })),
        conversations: conversations.rows.map((row) => ({ id: String(row.id), title: row.title, messageCount: Number(row.message_count), preview: row.preview, createdAt: row.created_at, updatedAt: row.updated_at }))
      });
    } catch (error) {
      console.error("UNBOUND COMPANY WORKSPACE READ ERROR:", error);
      return res.status(500).json({ error: "Could not load this company workspace." });
    }
  });

  router.post("/workspaces/:id/billing/portal", async (req, res) => {
    if (!validUuid(req.params.id)) return res.status(400).json({ error: "Invalid workspace ID." });
    try {
      const result = await getPool().query(
        `SELECT s.provider, s.provider_customer_id, m.role
           FROM company_workspace_subscriptions s
           JOIN company_workspace_members m ON m.workspace_id = s.workspace_id
          WHERE s.workspace_id = $1::uuid AND m.user_id = $2 AND m.status = 'active'
          LIMIT 1`,
        [req.params.id, req.user.id]
      );
      const subscription = result.rows[0];
      if (!subscription || !["owner", "admin"].includes(subscription.role)) return res.status(404).json({ error: "Company billing is not available for this workspace." });
      if (!subscription.provider_customer_id) return res.status(409).json({ error: "The billing provider has not linked this company customer yet." });
      const portal = await startPortal({
        subject: makeBillingSubject(`company:${req.params.id}`),
        email: req.user.email,
        providerCustomerId: subscription.provider_customer_id,
        returnUrl: publicOrigin ? `${publicOrigin}/company.html` : null,
        requestId: req.requestId || null
      });
      return res.json({ portal });
    } catch (error) {
      console.error("UNBOUND COMPANY BILLING PORTAL ERROR:", error);
      return res.status(503).json({ error: "Could not open company billing management." });
    }
  });

  router.delete("/workspaces/:id/members/:userId", async (req, res) => {
    if (!validUuid(req.params.id) || !/^\d+$/.test(String(req.params.userId || ""))) return res.status(400).json({ error: "Invalid workspace or member ID." });
    try {
      const result = await getPool().query(
        `DELETE FROM company_workspace_members target
          USING company_workspace_members actor
          WHERE target.workspace_id = $1::uuid AND target.user_id = $2
            AND actor.workspace_id = target.workspace_id AND actor.user_id = $3
            AND actor.status = 'active' AND actor.role IN ('owner','admin')
            AND (target.role = 'member' OR (actor.role = 'owner' AND target.role = 'admin'))
          RETURNING target.user_id`,
        [req.params.id, req.params.userId, req.user.id]
      );
      if (!result.rows[0]) return res.status(404).json({ error: "Employee seat not found or cannot be removed by this role." });
      return res.json({ ok: true, userId: String(result.rows[0].user_id) });
    } catch (error) {
      console.error("UNBOUND COMPANY MEMBER REMOVE ERROR:", error);
      return res.status(500).json({ error: "Could not remove this employee seat." });
    }
  });

  router.patch("/workspaces/:id/members/:userId", async (req, res) => {
    if (!validUuid(req.params.id) || !/^\d+$/.test(String(req.params.userId || ""))) return res.status(400).json({ error: "Invalid workspace or member ID." });
    const role = String(req.body?.role || "").trim().toLowerCase();
    if (!["admin", "member"].includes(role)) return res.status(400).json({ error: "Employee role must be admin or member." });
    try {
      const result = await getPool().query(
        `UPDATE company_workspace_members target SET role = $4
          FROM company_workspace_members actor
         WHERE target.workspace_id = $1::uuid AND target.user_id = $2
           AND actor.workspace_id = target.workspace_id AND actor.user_id = $3
           AND actor.status = 'active' AND actor.role = 'owner'
           AND target.role <> 'owner'
         RETURNING target.user_id, target.role`,
        [req.params.id, req.params.userId, req.user.id, role]
      );
      if (!result.rows[0]) return res.status(404).json({ error: "Employee seat not found or role cannot be changed." });
      return res.json({ ok: true, userId: String(result.rows[0].user_id), role: result.rows[0].role });
    } catch (error) {
      console.error("UNBOUND COMPANY MEMBER ROLE UPDATE ERROR:", error);
      return res.status(500).json({ error: "Could not update this employee role." });
    }
  });

  router.delete("/workspaces/:id/invites/:inviteId", async (req, res) => {
    if (!validUuid(req.params.id) || !/^\d+$/.test(String(req.params.inviteId || ""))) return res.status(400).json({ error: "Invalid workspace or invitation ID." });
    try {
      const result = await getPool().query(
        `UPDATE company_workspace_invites i SET revoked_at = NOW()
          FROM company_workspace_members m
         WHERE i.id = $1 AND i.workspace_id = $2::uuid
           AND i.accepted_at IS NULL AND i.revoked_at IS NULL
           AND m.workspace_id = i.workspace_id AND m.user_id = $3
           AND m.status = 'active' AND m.role IN ('owner','admin')
         RETURNING i.id`,
        [req.params.inviteId, req.params.id, req.user.id]
      );
      if (!result.rows[0]) return res.status(404).json({ error: "Pending invitation not found." });
      return res.json({ ok: true, id: String(result.rows[0].id) });
    } catch (error) {
      console.error("UNBOUND COMPANY INVITE REVOKE ERROR:", error);
      return res.status(500).json({ error: "Could not revoke this invitation." });
    }
  });

  router.post("/workspaces/:id/invites", async (req, res) => {
    if (!validUuid(req.params.id)) return res.status(400).json({ error: "Invalid workspace ID." });
    const email = cleanName(req.body?.email, 254).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: "Enter a valid employee email address." });
    const pool = getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const workspaceResult = await client.query(
        `SELECT w.id, w.seat_bundle, w.status, m.role
           FROM company_workspaces w JOIN company_workspace_members m ON m.workspace_id = w.id
          WHERE w.id = $1::uuid AND m.user_id = $2 AND m.status = 'active'
          FOR UPDATE OF w`,
        [req.params.id, req.user.id]
      );
      const workspace = workspaceResult.rows[0];
      if (!workspace || !["owner", "admin"].includes(workspace.role)) {
        await client.query("ROLLBACK");
        return res.status(404).json({ error: "Workspace not found." });
      }
      if (workspace.status !== "active") {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "Employee invitations are enabled after company checkout is confirmed.", code: "COMPANY_SUBSCRIPTION_INACTIVE" });
      }
      const existing = await client.query(
        `SELECT m.user_id
           FROM users u JOIN company_workspace_members m ON m.user_id = u.id
          WHERE lower(u.email) = $1 AND m.workspace_id = $2::uuid AND m.status = 'active'
          LIMIT 1`,
        [email, req.params.id]
      );
      if (existing.rows[0]) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "This employee already has a seat in the workspace.", code: "COMPANY_MEMBER_EXISTS" });
      }
      const used = await client.query(
        `SELECT
           (SELECT COUNT(*) FROM company_workspace_members WHERE workspace_id = $1::uuid AND status = 'active' AND role <> 'owner') +
           (SELECT COUNT(*) FROM company_workspace_invites WHERE workspace_id = $1::uuid AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > NOW()) AS seats_used`,
        [req.params.id]
      );
      if (Number(used.rows[0].seats_used) >= Number(workspace.seat_bundle)) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "All purchased employee seats are assigned.", code: "COMPANY_SEATS_FULL" });
      }
      const inviteToken = crypto.randomBytes(32).toString("base64url");
      const invite = await client.query(
        `INSERT INTO company_workspace_invites (workspace_id, email, role, token_hash, created_by_user_id, expires_at)
         VALUES ($1::uuid, $2, 'member', $3, $4, NOW() + INTERVAL '7 days')
         ON CONFLICT (workspace_id, email) WHERE accepted_at IS NULL AND revoked_at IS NULL
         DO UPDATE SET token_hash = EXCLUDED.token_hash, created_by_user_id = EXCLUDED.created_by_user_id,
                       expires_at = EXCLUDED.expires_at, created_at = NOW()
         RETURNING id, expires_at, created_at`,
        [req.params.id, email, inviteTokenHash(inviteToken), req.user.id]
      );
      await client.query("COMMIT");
      const inviteUrl = `${String(publicOrigin || "").replace(/\/$/, "")}/company.html?invite=${encodeURIComponent(inviteToken)}`;
      return res.status(201).json({ invite: { id: String(invite.rows[0].id), email, role: "member", expiresAt: invite.rows[0].expires_at, url: inviteUrl } });
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch (_) {}
      console.error("UNBOUND COMPANY INVITE CREATE ERROR:", error);
      return res.status(500).json({ error: "Could not create the employee invitation." });
    } finally {
      client.release();
    }
  });

  router.post("/invites/accept", async (req, res) => {
    const token = String(req.body?.token || "").trim();
    if (!/^[A-Za-z0-9_-]{40,60}$/.test(token)) return res.status(400).json({ error: "Invalid invitation." });
    const client = await getPool().connect();
    try {
      await client.query("BEGIN");
      const inviteResult = await client.query(
        `SELECT i.id, i.workspace_id, i.email, w.status, w.seat_bundle
           FROM company_workspace_invites i JOIN company_workspaces w ON w.id = i.workspace_id
          WHERE i.token_hash = $1 AND i.accepted_at IS NULL AND i.revoked_at IS NULL
            AND i.expires_at > NOW()
          FOR UPDATE OF i, w`,
        [inviteTokenHash(token)]
      );
      const invite = inviteResult.rows[0];
      if (!invite || invite.status !== "active" || String(invite.email).toLowerCase() !== String(req.user.email).toLowerCase()) {
        await client.query("ROLLBACK");
        return res.status(404).json({ error: "This invitation is invalid, expired, or was sent to another account." });
      }
      const usage = await client.query(
        "SELECT COUNT(*)::int AS count FROM company_workspace_members WHERE workspace_id = $1::uuid AND status = 'active' AND role <> 'owner'",
        [invite.workspace_id]
      );
      if (Number(usage.rows[0].count) >= Number(invite.seat_bundle)) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "The company has no unassigned seats." });
      }
      await client.query(
        `INSERT INTO company_workspace_members (workspace_id, user_id, role, status, added_by_user_id, joined_at)
         VALUES ($1::uuid, $2, 'member', 'active', NULL, NOW())
         ON CONFLICT (workspace_id, user_id) DO UPDATE SET status = 'active', joined_at = NOW()`,
        [invite.workspace_id, req.user.id]
      );
      await client.query("UPDATE company_workspace_invites SET accepted_at = NOW() WHERE id = $1", [invite.id]);
      await client.query("COMMIT");
      return res.json({ ok: true, workspaceId: String(invite.workspace_id) });
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch (_) {}
      console.error("UNBOUND COMPANY INVITE ACCEPT ERROR:", error);
      return res.status(500).json({ error: "Could not accept this company invitation." });
    } finally {
      client.release();
    }
  });

  router.post("/workspaces/:id/conversations", async (req, res) => {
    if (!validUuid(req.params.id)) return res.status(400).json({ error: "Invalid workspace ID." });
    const title = cleanName(req.body?.title, 160) || "New shared conversation";
    try {
      const membership = await getPool().query(
        `SELECT 1 FROM company_workspace_members m JOIN company_workspaces w ON w.id = m.workspace_id
          WHERE m.workspace_id = $1::uuid AND m.user_id = $2 AND m.status = 'active' AND w.status = 'active' LIMIT 1`,
        [req.params.id, req.user.id]
      );
      if (!membership.rows[0]) return res.status(404).json({ error: "Active company workspace not found." });
      const result = await getPool().query(
        `INSERT INTO conversations (user_id, company_workspace_id, title, depth_style, product_mode)
         VALUES ($1, $2::uuid, $3, 'work', 'standard')
         RETURNING id, title, depth_style, product_mode, company_workspace_id, created_at, updated_at`,
        [req.user.id, req.params.id, title]
      );
      return res.status(201).json({ conversation: { id: String(result.rows[0].id), title, workspaceId: req.params.id, createdAt: result.rows[0].created_at } });
    } catch (error) {
      console.error("UNBOUND COMPANY SHARED CONVERSATION CREATE ERROR:", error);
      return res.status(500).json({ error: "Could not create a shared conversation." });
    }
  });

  return router;
}

module.exports = { createCompanyWorkspaceRouter, getCompanyPricing, publicWorkspace, inviteTokenHash };

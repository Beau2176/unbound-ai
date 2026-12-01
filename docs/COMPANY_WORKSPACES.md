# Company workspaces

Company subscriptions are billed once per workspace. Each bundle covers that many employee seats; the owner manages the subscription and is not counted against the purchased employee seats. Employees use individual UNBOUND AI accounts, and seats are managed by the company owner or an administrator. A company subscription includes Premium access for active employees and a shared workspace conversation list. Private account conversations remain private.

## Monthly catalog

The individual Premium reference price is $29.99 per month, matching the plan repricing in PR #157. Company bundles use that seat price, with the requested volume discounts:

| Seats | Monthly total | Per seat | Discount |
|---:|---:|---:|---:|
| 5 | $149.95 | $29.99 | — |
| 10 | $299.90 | $29.99 | — |
| 25 | $749.75 | $29.99 | — |
| 50 | $1,499.50 | $29.99 | — |
| 100 | $2,849.05 | $28.49 | 5% |
| 250 | $7,122.63 | $28.49 | 5% |
| 500 | $13,495.50 | $26.99 | 10% |

Amounts are calculated in integer cents. The 1-seat offer is the individual Premium subscription, not a company bundle.

## Checkout setup

Company checkout uses the same authenticated Segpay integration as individual subscriptions. Create a distinct recurring pay page for each company bundle and configure its reference:

- `SEGPAY_COMPANY_5_PAY_PAGE_REF` — $149.95 per month.
- `SEGPAY_COMPANY_10_PAY_PAGE_REF` — $299.90 per month.
- `SEGPAY_COMPANY_25_PAY_PAGE_REF` — $749.75 per month.
- `SEGPAY_COMPANY_50_PAY_PAGE_REF` — $1,499.50 per month.
- `SEGPAY_COMPANY_100_PAY_PAGE_REF` — $2,849.05 per month.
- `SEGPAY_COMPANY_250_PAY_PAGE_REF` — $7,122.63 per month.
- `SEGPAY_COMPANY_500_PAY_PAGE_REF` — $13,495.50 per month.

The company checkout JWT signs the selected amount and opaque workspace billing subject. Postbacks must return `REF1`, `REF2`, `REF3`, and the transaction amount; the subscription becomes active only after a verified postback. No seat or shared-conversation access is granted from the browser checkout return page.

## Workspace access

Owners can invite employees by email using a private, single-use invitation link that expires after seven days. The invitee must be signed into the matching email account. Invitations reserve seats; accepting an invitation assigns one. Owners can promote employees to workspace administrator, and owners or administrators can remove employee seats. Each active member can create and participate in workspace conversations; company conversations appear in signed-in history, while conversations without a workspace remain account-private.

Company payment setup remains externally gated. A missing pay-page reference returns checkout unavailable and does not create an active subscription. Complete Segpay approval, recurring-package configuration, signed-field confirmation, and postback verification before accepting live company subscriptions.

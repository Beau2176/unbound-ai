const fs = require("fs");
const path = require("path");
const Module = require("module");
const {
  integrateEmailVerificationServerSource
} = require("./email/server-integration");
const {
  integrateBillingServerSource
} = require("./billing/server-integration");
const {
  integrateGrowthServerSource
} = require("./growth/server-integration");
const {
  integrateFileAnalysisServerSource
} = require("./files/server-integration");
const {
  integrateArtifactServerSource
} = require("./artifacts/server-integration");
const {
  integrateImageUnderstandingServerSource
} = require("./images/server-integration");
const {
  integrateVoiceServerSource
} = require("./voice/server-integration");
const {
  integrateCommandCenterServerSource
} = require("./command-center/server-integration");
const {
  integrateScheduledTasksServerSource
} = require("./tasks/server-integration");
const {
  integrateAgentServerSource
} = require("./agents/server-integration");
const {
  integrateMemoryServerSource
} = require("./memory/server-integration");
const {
  integrateFutureCoreV2ServerSource
} = require("./orchestration/server-integration");
const {
  integratePlatformParityServerSource
} = require("./platform/server-integration");
const {
  integrateCompanyWorkspaceServerSource
} = require("./company/server-integration");
const {
  integrateAdaptiveKnowledgeServerSource
} = require("./knowledge/server-integration");
const {
  integrateModeLibraryServerSource
} = require("./preferences/mode-server-integration");
const {
  integrateAdvertisingAnalyticsServerSource
} = require("./advertising/server-integration");
const {
  integrateAdvertisingPolicyServerSource
} = require("./advertising/policy-server-integration");
const {
  integrateModelRoutingServerSource
} = require("./ai/model-routing-server-integration");
const {
  integrateChatLatencyServerSource
} = require("./ai/chat-latency-server-integration");
const {
  integrateConnectedAppsServerSource
} = require("./connections/server-integration");
const {
  integrateLaunchDashboardServerSource
} = require("./ops/launch-dashboard-server-integration");
const {
  integrateAdminThreeTierServerSource
} = require("./access/admin-three-tier-server-integration");
const {
  integrateLaunchRehearsalServerSource
} = require("./ops/launch-rehearsal-server-integration");
const {
  integratePlanTierNormalizationServerSource
} = require("./access/plan-tier-normalization-server-integration");
const {
  integrateDiagnosticsServerSource
} = require("./ops/diagnostics-server-integration");
const {
  integrateRuntimeCapabilitiesServerSource
} = require("./capabilities/server-integration");
const {
  integrateActionControlServerSource
} = require("./actions/server-integration");
const {
  integrateAbuseEvidenceServerSource
} = require("./security/abuse-evidence-server-integration");
const {
  integrateLawEnforcementServerSource
} = require("./security/law-enforcement-server-integration");
const {
  integrateAdultStepUpServerSource
} = require("./security/adult-step-up-server-integration");
const {
  integrateNativeShellServerSource
} = require("./ui/native-shell-server-integration");
const {
  integrateUsageBudgetServerSource
} = require("./usage/server-integration");
const {
  startSelfHealingSupervisor
} = require("./ops/self-heal");
const {
  registerBuiltInAgeVerificationProviders
} = require("./age/providers/register");

function compileIntegratedServer({
  serverPath = path.join(__dirname, "server.js"),
  parentModule = module
} = {}) {
  registerBuiltInAgeVerificationProviders();

  const source = fs.readFileSync(serverPath, "utf8");
  const emailIntegratedSource = integrateEmailVerificationServerSource(source);
  const billingIntegratedSource = integrateBillingServerSource(emailIntegratedSource);
  const fileIntegratedSource = integrateFileAnalysisServerSource(billingIntegratedSource);
  const artifactIntegratedSource = integrateArtifactServerSource(fileIntegratedSource);
  let integratedSource = integrateImageUnderstandingServerSource(artifactIntegratedSource);
  integratedSource = integrateVoiceServerSource(integratedSource);
  integratedSource = integrateCommandCenterServerSource(integratedSource);
  integratedSource = integrateScheduledTasksServerSource(integratedSource);
  integratedSource = integrateAgentServerSource(integratedSource);
  integratedSource = integrateMemoryServerSource(integratedSource);
  integratedSource = integrateFutureCoreV2ServerSource(integratedSource);
  integratedSource = integratePlatformParityServerSource(integratedSource);
  integratedSource = integrateCompanyWorkspaceServerSource(integratedSource);
  integratedSource = integrateAdaptiveKnowledgeServerSource(integratedSource);
  integratedSource = integrateModeLibraryServerSource(integratedSource);
  integratedSource = integrateAdvertisingAnalyticsServerSource(integratedSource);
  integratedSource = integrateAdvertisingPolicyServerSource(integratedSource);
  integratedSource = integrateModelRoutingServerSource(integratedSource);
  integratedSource = integrateChatLatencyServerSource(integratedSource);
  integratedSource = integrateConnectedAppsServerSource(integratedSource);
  integratedSource = integrateLaunchDashboardServerSource(integratedSource);
  integratedSource = integrateAdminThreeTierServerSource(integratedSource);
  integratedSource = integrateLaunchRehearsalServerSource(integratedSource);
  integratedSource = integratePlanTierNormalizationServerSource(integratedSource);
  integratedSource = integrateDiagnosticsServerSource(integratedSource);
  integratedSource = integrateRuntimeCapabilitiesServerSource(integratedSource);
  integratedSource = integrateActionControlServerSource(integratedSource);
  integratedSource = integrateAbuseEvidenceServerSource(integratedSource);
  integratedSource = integrateLawEnforcementServerSource(integratedSource);
  integratedSource = integrateAdultStepUpServerSource(integratedSource);
  integratedSource = integrateNativeShellServerSource(integratedSource);
  integratedSource = integrateUsageBudgetServerSource(integratedSource);
  integratedSource = integrateGrowthServerSource(integratedSource);

  const runtimeModule = new Module(serverPath, parentModule);
  runtimeModule.filename = serverPath;
  runtimeModule.paths = Module._nodeModulePaths(path.dirname(serverPath));
  runtimeModule._compile(integratedSource, serverPath);
  return runtimeModule;
}

if (require.main === module) {
  compileIntegratedServer();
  startSelfHealingSupervisor({
    rootDir: __dirname,
    port: Number(process.env.PORT || 3000)
  });
}

module.exports = {
  compileIntegratedServer,
  startSelfHealingSupervisor
};

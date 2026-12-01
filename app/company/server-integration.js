"use strict";

function integrateCompanyWorkspaceServerSource(serverSource) {
  let source = String(serverSource || "");
  if (!source.trim()) throw new Error("Company workspace integration requires server source.");
  const marker = 'const { createPlatformRouter } = require("./platform/routes");';
  if (source.includes('const { createCompanyWorkspaceRouter } = require("./company/routes");')) return source;
  const first = source.indexOf(marker);
  if (first < 0 || source.indexOf(marker, first + marker.length) >= 0) {
    const error = new Error("Company workspace integration could not find the platform router import.");
    error.code = "COMPANY_WORKSPACE_INTEGRATION_MARKER_MISSING";
    throw error;
  }
  return source.replace(marker, `${marker}\nconst { createCompanyWorkspaceRouter } = require("./company/routes");`);
}

module.exports = { integrateCompanyWorkspaceServerSource };

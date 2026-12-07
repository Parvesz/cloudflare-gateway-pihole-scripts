import { deleteZeroTrustRule, getZeroTrustRules } from "./lib/api.js";
import { DELETION_ENABLED } from "./lib/constants.js";
import { notifyWebhook } from "./lib/utils.js";

if (!DELETION_ENABLED) {
  console.warn(
    "Rule deletion is disabled. To intentionally remove CGPS rules, set CGPS_DELETION_ENABLED=true and rerun this script."
  );
  process.exit(0);
}

const { result: rules } = await getZeroTrustRules();
const cgpsRules = (rules || []).filter(({ name }) =>
  name === "CGPS Filter Lists" || name === "CGPS Filter Lists - SNI Based Filtering"
);

if (!cgpsRules.length) {
  console.warn("No known CGPS rules found; nothing to delete.");
} else {
  for (const rule of cgpsRules) {
    console.log(`Deleting rule ${rule.name}...`);
    await deleteZeroTrustRule(rule.id);
  }
  console.log(`Deleted ${cgpsRules.length} CGPS rule(s).`);
}

await notifyWebhook(`CF Gateway Rule Delete script finished running (${cgpsRules.length} rules)`);
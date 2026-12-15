// GET /api/workflows — latest GitHub Actions status + next scheduled trigger
// for every data pipeline workflow (edge-cached 5 minutes).
import { serveCached } from "../_shared.js";
import { buildWorkflowStatus } from "../_workflows.js";

export function onRequestGet(context) {
  return serveCached(
    context,
    "application/json; charset=utf-8",
    async () => {
      const data = await buildWorkflowStatus(context.env);
      return { body: JSON.stringify(data), sMaxAge: data.live ? 300 : 60 };
    },
    300
  );
}

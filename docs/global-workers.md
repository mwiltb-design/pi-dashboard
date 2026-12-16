# Global workers and Multistep Board

Keep model selection global in ~/.pi-dashboard/workers/models.json. Use one Sub-Pi workhorse and standard/advanced Codex, Antigravity and optional Claude CLI slots. Resolve at dispatch, keep run history, validate from provider catalogs and preserve legacy data. Keep the primary model independent.

Use direct handling for trivial work and one worker for routine work. Require a project board for Moderate, Complex and escalated delegations. Record criteria, routes, task IDs and Pi decisions. Preserve approved steps during corrections.

Verify with targeted automated checks and builds. Back up installed resources, deploy and compare hashes. Leave interactive testing to the user and keep Git local.

## Operating the settings

Open System → Global worker models. Refresh and validate checks Pi's model list, the local Codex model cache and the output of agy models. It does not run inference. Saving applies selections and preferences to all projects. Claude CLI starts disabled. Enable it in Workers and assign CLI aliases in System. Alias availability depends on the subscription. A blank slot or a selection missing from the last scan blocks that route. Refresh after changing accounts or providers. A scan with an unavailable provider leaves its catalog empty until a successful refresh.

The project board stores objectives, task types and worker choices. Use dashboard_get_plan after a restart and check the linked task before retrying. For a complex goal, approve the planner's findings before amending subsequent steps. Use the linked task ID and verification notes for every verdict. Only a completed worker task is eligible for approval.

## Dynamic routing update

Keep the five saved selections and add optional Claude slots. Respect provider availability and soft preferences, favor Antigravity for web research, and let Pi choose at dispatch. Use Research, Plan, Implement and Review objectives. Moderate and escalated work use Pi verification. Complex work requires a different model family before final acceptance. Match the System settings and plan controls to dashboard styles. Test migration, routing, review gates and builds, then back up and update the local installation only.

// Opensky-style workflows for dsh-opensky, ported from Opensky 0.9.2 app/workflows.js (MIT).
// Text forms: "list workflows", "save workflow <name> [...]", "delete workflow <name>",
// "run workflow <name> [inputs]", plus Record & Replay helpers:
// "rename|name workflow <old> <new>", "set workflow <name> input <step> <field>",
// "unset workflow <name> input <step>".
// Public facade: command handlers and orchestration live in runtime/workflow-*.js.
export { compile } from './runtime/workflow-compile.js'
export { WorkflowRecorder } from './runtime/workflow-recorder.js'
export { acquireWorkflowLock, saveWorkflowDraft, saveWorkflowDraftAsync } from './runtime/workflow-store.js'
export { managesWorkflows, isWorkflow } from './runtime/workflow-commands.js'
export { workflow } from './runtime/workflow-dispatch.js'
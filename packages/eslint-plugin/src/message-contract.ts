// PRD G-1: every rule's message names the root-cause fix. The contract is checked in a test on the
// real plugin, so a rule without a `Fix:` part cannot ship.

/** The parts of a plugin the message contract reads. */
export interface ContractPlugin {
  rules: Record<string, { meta?: { messages?: Record<string, string> | undefined } | undefined }>;
  configs: { node: { rules?: Record<string, unknown> | undefined } };
}

const FIX = /\. Fix: \S/;
const PREFIX = "trellis/";

function ruleFindings(id: string, messages: Record<string, string> | undefined): string[] {
  if (messages === undefined || Object.keys(messages).length === 0) {
    return [`rule ${id}: no meta.messages; every report needs a message that names its fix`];
  }
  return Object.entries(messages)
    .filter(([, text]) => !FIX.test(text))
    .map(([messageId]) => `rule ${id}: message ${messageId} has no ". Fix: <the fix>" part`);
}

/**
 * One finding per rule message without `. Fix: ` and text after it, per rule without
 * `meta.messages`, and per rule id in `configs.node` that is not `trellis/<a rule of the plugin>`.
 */
export function messageContract(plugin: ContractPlugin): string[] {
  const messages = Object.entries(plugin.rules).flatMap(([id, rule]) =>
    ruleFindings(id, rule.meta?.messages),
  );
  const preset = Object.keys(plugin.configs.node.rules ?? {})
    .filter((ruleId) => {
      const name = ruleId.startsWith(PREFIX) ? ruleId.slice(PREFIX.length) : undefined;
      return name === undefined || !Object.hasOwn(plugin.rules, name);
    })
    .map((ruleId) => `configs.node: ${ruleId} is not a rule of the plugin`);
  return [...messages, ...preset];
}

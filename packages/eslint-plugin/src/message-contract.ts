// PRD G-1: every rule's message names the root-cause fix. The contract is checked in a test on the
// real plugin, so a rule without a `Fix:` part cannot ship.

/** The parts of a plugin the message contract reads. */
export interface ContractPlugin {
  rules: Record<string, { meta?: { messages?: Record<string, string> | undefined } | undefined }>;
  configs: {
    node: {
      plugins?: Record<string, unknown> | undefined;
      rules?: Record<string, unknown> | undefined;
    };
  };
}

const FIX = /\. Fix: \S/;

function ruleFindings(id: string, messages: Record<string, string> | undefined): string[] {
  if (messages === undefined || Object.keys(messages).length === 0) {
    return [`rule ${id}: no meta.messages; every report needs a message that names its fix`];
  }
  return Object.entries(messages)
    .filter(([, text]) => !FIX.test(text))
    .map(([messageId]) => `rule ${id}: message ${messageId} has no ". Fix: <the fix>" part`);
}

/** Rule ids of the preset that are not `<a prefix the preset registers the plugin as>/<rule>`. */
function presetFindings(plugin: ContractPlugin): string[] {
  const { plugins = {}, rules = {} } = plugin.configs.node;
  const prefixes = Object.keys(plugins).filter((prefix) => plugins[prefix] === plugin);
  const unregistered = prefixes.length === 0 ? ["configs.node: does not register the plugin"] : [];
  const foreign = Object.keys(rules)
    .filter((ruleId) => {
      const prefix = prefixes.find((candidate) => ruleId.startsWith(`${candidate}/`));
      return prefix === undefined || !Object.hasOwn(plugin.rules, ruleId.slice(prefix.length + 1));
    })
    .map((ruleId) => `configs.node: ${ruleId} is not a rule of the plugin`);
  return [...unregistered, ...foreign];
}

/**
 * One finding per rule message without `. Fix: ` and text after it, per rule without
 * `meta.messages`, per rule id in `configs.node` that is not one of the plugin's rules under the
 * prefix the preset registers it as, and one if the preset does not register the plugin.
 */
export function messageContract(plugin: ContractPlugin): string[] {
  const messages = Object.entries(plugin.rules).flatMap(([id, rule]) =>
    ruleFindings(id, rule.meta?.messages),
  );
  return [...messages, ...presetFindings(plugin)];
}

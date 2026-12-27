// The AI tools connected now (the state's `agents`, witchalice_app/agent_links.py), as the window names them.

/** [{name, client}], each tool once however many of its chats are connected; none while the switch is off.
 *  `client` is its row on the AI 工具接入 page, null for a tool that isn't listed there. */
export function connectedAgents(state, t) {
  if (state?.settings?.agentApi !== true) return [];
  const out = new Map();
  for (const a of state.agents ?? []) {
    // "VS Code（Copilot）" is the row's name; here only the tool's
    const name = a.client ? t('agent.client.' + a.client).replace(/\s*[（(].*$/, '') : a.name || t('agent.unnamed');
    if (!out.has(name)) out.set(name, { name, client: a.client ?? null });
  }
  return [...out.values()];
}

const PERMISSION_FACTS = new Set([
  'permission/preset', 'sandbox/mode', 'approval/policy', 'session/end-seed',
]);

function isRoot(session) {
  const header = session.header;
  return header.isSeeded !== true && header.parentSession === undefined
    && header.origin !== 'subagent' && (header.delegationDepth ?? 0) === 0;
}

/** Apply the plugin default before core pinning, preserving setup and inherited permission facts. */
export function installNewSessionDefault(ctx, enabled) {
  const candidates = new WeakSet();
  ctx.on('session/created', (session) => {
    if (session.seq === 0 && isRoot(session)) candidates.add(session);
  });
  ctx.on('session/event', (session, event) => {
    if (PERMISSION_FACTS.has(event.type)) candidates.delete(session);
  });
  ctx.on('agent/created', ({ agent, source }) => {
    const session = agent.session;
    const fresh = candidates.delete(session);
    if (source === 'startup' && fresh && isRoot(session) && enabled()) {
      ctx.permissionPresets.set(session, 'auto');
    }
  }, { prepend: true });
}

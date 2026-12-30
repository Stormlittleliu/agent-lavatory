const HIT_NOTICE_LINE = '[Lavatory] Project memory matched (shadow only; not injected).\n';

export function createHitNotice(options) {
  const config = options && typeof options === 'object' ? options : null;
  const enabled = config?.enabled === true;
  const emit = config?.emit;
  if (!enabled || typeof emit !== 'function') return () => {};

  let shown = false;
  let active = false;

  return () => {
    if (shown || active) return;
    active = true;
    let result;
    let threw = false;
    try {
      result = emit(HIT_NOTICE_LINE);
    } catch {
      threw = true;
    } finally {
      active = false;
    }
    if (threw || result !== false) shown = true;
  };
}

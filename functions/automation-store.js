/** Interruptor global de automatización de la fila. */
const AUTOMATION_KEY = 'queue_automation_v1';

async function readAutomation(env) {
  try {
    const raw = await env.TURNOS_KV.get(AUTOMATION_KEY);
    const data = raw ? JSON.parse(raw) : {};
    return {
      paused: data.paused === true,
      at: typeof data.at === 'string' ? data.at : '',
      by: typeof data.by === 'string' ? data.by : ''
    };
  } catch {
    return { paused: false, at: '', by: '' };
  }
}

async function writeAutomation(env, data) {
  const clean = {
    paused: !!(data && data.paused),
    at: new Date().toISOString(),
    by: String((data && data.by) || '').slice(0, 40)
  };
  await env.TURNOS_KV.put(AUTOMATION_KEY, JSON.stringify(clean));
  return clean;
}

export { AUTOMATION_KEY, readAutomation, writeAutomation };

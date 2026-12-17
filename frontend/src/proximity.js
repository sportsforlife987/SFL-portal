const service = '72364338-951e-4c97-80bd-a4b086dc93a8';
const characteristic = 'af778119-e748-4445-b6a4-734e2731e299';

export function proximityClient() {
  let device, key, selected, connecting, disconnected, verified, generation = 0;
  function lost(event) {
    if (event.target === device) disconnected = !!verified;
  }
  function attach(value) {
    device = value;
    device.addEventListener('gattserverdisconnected', lost);
  }
  function stop() {
    generation++;
    if (device) {
      device.removeEventListener('gattserverdisconnected', lost);
      device.gatt?.disconnect();
    }
    key = device = selected = connecting = undefined;
    verified = disconnected = false;
  }
  function save(value) {
    selected = value;
    try {
      if (value) localStorage.setItem(key, value);
      else localStorage.removeItem(key);
    } catch {}
  }
  async function restore(user) {
    stop();
    key = 'sfl-ble:' + user;
    try { selected = localStorage.getItem(key); } catch {}
    if (!selected || !navigator.bluetooth?.getDevices) return;
    const current = generation;
    try {
      const known = await navigator.bluetooth.getDevices();
      const saved = known.find(item => item.id === selected);
      if (saved && current === generation && !device) attach(saved);
    } catch {}
  }
  async function choose() {
    const current = generation;
    const chosen = await navigator.bluetooth.requestDevice({ filters: [{ services: [service] }] });
    if (current !== generation) return;
    const storageKey = key;
    stop();
    key = storageKey;
    attach(chosen);
    save(chosen.id);
  }
  function disable() {
    const storageKey = key;
    save(null);
    stop();
    key = storageKey;
  }
  async function read(peer, current) {
    const gatt = await peer.gatt.connect();
    if (generation !== current) {
      if (peer !== device) gatt.disconnect();
      return;
    }
    const primary = await gatt.getPrimaryService(service);
    const field = await primary.getCharacteristic(characteristic);
    const bytes = await field.readValue();
    if (generation !== current || bytes.byteLength !== 16 || !gatt.connected) return;
    return Array.from({ length: 16 }, (_, i) => bytes.getUint8(i).toString(16).padStart(2, '0')).join('');
  }
  async function sample(activity) {
    if (!selected) return;
    const current = generation;
    let proof;
    if (device && !connecting) {
      const pending = read(device, current).catch(() => undefined);
      connecting = pending;
      pending.finally(() => { if (connecting === pending) connecting = undefined; });
      proof = await Promise.race([pending, new Promise(resolve => setTimeout(resolve, 3500))]);
    }
    if (generation !== current) return;
    let available = false;
    try { available = !!(await navigator.bluetooth?.getAvailability()); } catch {}
    return { proof, activity: activity || 'unknown',
      disconnected: !!(available && disconnected && device && !device.gatt.connected) };
  }
  function confirm(label) {
    if (label === 'Nearby') { verified = true; disconnected = false; }
    if (label === 'Unverified phone') { verified = false; disconnected = false; }
  }
  return { restore, stop, choose, disable, sample, confirm, enabled: () => !!selected };
}

import { BlockList, isIP } from 'node:net';

function address(value) {
  const ip = typeof value === 'string' ? value.trim().replace(/^::ffff:(?=\d+\.)/i, '') : '';
  return isIP(ip) ? ip : '';
}

function rules(value, setting, allowSubnet = true) {
  const list = new BlockList();
  for (const entry of (value ?? '').split(/[\s,]+/u).filter(Boolean)) {
    const [host, prefix, ...extra] = entry.split('/');
    const ip = address(host);
    const version = isIP(ip);
    const family = version === 4 ? 'ipv4' : 'ipv6';
    if (!version || extra.length || (prefix != null &&
      (!allowSubnet || !/^\d{1,3}$/u.test(prefix) || Number(prefix) > (version === 4 ? 32 : 128)))) {
      throw new Error('Invalid address or CIDR in ' + setting + '.');
    }
    if (prefix == null) list.addAddress(ip, family);
    else list.addSubnet(ip, Number(prefix), family);
  }
  return ip => Boolean(ip) && list.check(ip, isIP(ip) === 4 ? 'ipv4' : 'ipv6');
}

const loopback = rules('127.0.0.0/8,::1', 'loopback');

export function officeNetworkCheck(env) {
  const office = rules(env.ATTENDANCE_OFFICE_NETWORKS, 'ATTENDANCE_OFFICE_NETWORKS');
  const vpn = rules(env.ATTENDANCE_VPN_NETWORKS, 'ATTENDANCE_VPN_NETWORKS');
  const trustedProxy = rules(env.ATTENDANCE_TRUSTED_PROXIES, 'ATTENDANCE_TRUSTED_PROXIES', false);
  return req => {
    const peer = address(req.socket?.remoteAddress);
    const ip = trustedProxy(peer) ? address(req.headers['x-real-ip']) : peer;
    if (!ip || loopback(ip)) return 'unverified';
    if (vpn(ip)) return 'needs-review';
    return office(ip) ? 'office-verified' : 'unverified';
  };
}

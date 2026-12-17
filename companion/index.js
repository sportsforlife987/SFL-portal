import { registerRootComponent } from 'expo';
import React, { useEffect, useState } from 'react';
import { View, Text, TextInput, Button, ScrollView } from 'react-native';
import * as Location from 'expo-location';
import * as Tasks from 'expo-task-manager';
import * as Store from 'expo-secure-store';

const task = 'sfl-distance';
const url = 'https://sfl-portal.vercel.app/api/phone-distance';
const storage = { keychainAccessible: Store.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };
async function post(body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch(url, { method: 'POST', credentials: 'omit',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: controller.signal });
    if (!response.ok) throw Object.assign(new Error('Check your pairing code and active shift.'), { status: response.status });
    return await response.json();
  } finally { clearTimeout(timer); }
}
async function stop() {
  const secret = await Store.getItemAsync(task);
  await Store.deleteItemAsync(task);
  await Store.deleteItemAsync('lease');
  if (await Location.hasStartedLocationUpdatesAsync(task)) await Location.stopLocationUpdatesAsync(task);
  if (secret) await post({ action: 'stop', secret }).catch(() => {});
}
Tasks.defineTask(task, async ({ data, error }) => {
  const secret = await Store.getItemAsync(task);
  if (!secret || error) return stop();
  const now = Date.now();
  if (now >= Number(await Store.getItemAsync('lease'))) return stop();
  const last = JSON.parse(await Store.getItemAsync('lastCheck') || 'null');
  if (last && now - last.time < 15000) return;
  const fix = data?.locations?.at(-1);
  if (!fix || Date.now() - fix.timestamp > 30000 || fix.coords.accuracy == null) return;
  const { latitude, longitude, accuracy } = fix.coords;
  try {
    const result = await post({ secret, at: fix.timestamp, location: { latitude, longitude, accuracy } });
    if (secret !== await Store.getItemAsync(task)) return;
    if (result.stopped) return stop();
    await Store.setItemAsync('lease', String(Date.now() + 120000), storage);
    await Store.setItemAsync('lastCheck', JSON.stringify({ time: Date.now(), text: result.status }), storage);
  } catch (e) {
    if ([401,409].includes(e.status) && secret === await Store.getItemAsync(task)) await stop();
  }
});

function App() {
  const [code, setCode] = useState('');
  const [running, setRunning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  useEffect(() => {
    async function refresh() {
      const active = await Location.hasStartedLocationUpdatesAsync(task);
      setRunning(active);
      const last = JSON.parse(await Store.getItemAsync('lastCheck') || 'null');
      if (active) setNote(last && Date.now() - last.time < 45000 ? last.text : 'Waiting for fresh readings');
    }
    refresh();
    const timer = setInterval(refresh, 5000);
    return () => clearInterval(timer);
  }, []);
  async function toggle() {
    setBusy(true);
    try {
      if (running) {
        await stop();
        setRunning(false);
        setNote('Sharing stopped');
        return;
      }
      if (!(await Location.requestForegroundPermissionsAsync()).granted ||
          !(await Location.requestBackgroundPermissionsAsync()).granted)
        throw new Error('Allow precise location and background access in Settings to pair.');
      const { secret } = await post({ action: 'pair', code: code.trim().toLowerCase() });
      await Store.setItemAsync(task, secret, storage);
      await Store.setItemAsync('lease', String(Date.now() + 120000), storage);
      await Store.deleteItemAsync('lastCheck');
      await Location.startLocationUpdatesAsync(task, {
        accuracy: Location.Accuracy.High, distanceInterval: 0, timeInterval: 20000,
        pausesUpdatesAutomatically: false, showsBackgroundLocationIndicator: true,
        foregroundService: { notificationTitle: 'SFL distance check active',
          notificationBody: 'Sharing shift location. Open SFL Companion to stop.', killServiceOnDestroy: true }
      });
      setRunning(true);
      setCode('');
      setNote('Waiting for fresh readings');
    } catch (e) {
      if (!running) await stop().catch(() => {});
      setNote(e.message);
    } finally { setBusy(false); }
  }
  return <ScrollView contentContainerStyle={{ padding: 26, paddingTop: 85, gap: 22, backgroundColor: '#f5f7ff', flexGrow: 1 }}>
    <Text style={{ color: '#0057d9', fontWeight: 'bold' }}>SFL COMPANION</Text>
    <Text style={{ fontSize: 30, fontWeight: 'bold' }}>{running ? 'Sharing location' : 'Pair your laptop'}</Text>
    <Text style={{ fontSize: 17, lineHeight: 25 }}>Allow precise location and choose Always or Allow all the time for locked-screen checks. While paired, SFL receives location even in the background. Your manager sees review times after five minutes beyond 15 metres. Stop sharing at any time. Pair again after a break or a two-minute connection loss.</Text>
    {!running && <View style={{gap: 12}}><Text>Choose Pair phone on your laptop. Enter the 12-character code below.</Text>
      <TextInput accessibilityLabel="Pairing code" autoCapitalize="none" autoCorrect={false} value={code} onChangeText={setCode} maxLength={12}
        style={{ backgroundColor: 'white', padding: 16, borderRadius: 10, fontSize: 21 }} /></View>}
    <Button disabled={busy || (!running && !/^[a-f0-9]{12}$/i.test(code))} title={running ? 'Stop sharing' : 'Pair and share location'} onPress={toggle} />
    <Text accessibilityLiveRegion="polite">{note}</Text>
  </ScrollView>;
}
registerRootComponent(App);

import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { isTauri } from '@tauri-apps/api/core';
import { registerSave } from '../services/autosave';
import { settings, type PluginInfo } from '../services/core';
import { startupPage, useGeneralPreferences } from '../services/general-preferences';
import { useAppStore, type Tab } from '../stores/app';

let applied = false;
let pageWrite = Promise.resolve();
const pathOf = (page: string) => page.split(/[?#]/, 1)[0];

export function useStartupPage(
  navigation: readonly { path: string; plugin?: string }[],
  installed: { data?: PluginInfo[]; isPending: boolean },
) {
  const location = useLocation();
  const navigate = useNavigate();
  const general = useGeneralPreferences();
  const [settled, setSettled] = useState(applied || !isTauri());
  const initialLocation = useRef(location.key);
  const redirecting = useRef(false);
  const lastWritten = useRef<string | null>(null);
  const chosenPage = startupPage(general.data);
  const session = useQuery({
    queryKey: ['startup-session'],
    enabled: !settled && chosenPage === 'last',
    networkMode: 'always',
    queryFn: async () => {
      const [last, tabs] = await Promise.all([
        settings.get<string>('ui.lastPage'),
        settings.get<Tab[]>('ui.session'),
      ]);
      return { last, tabs: Array.isArray(tabs) ? tabs : [] };
    },
  });

  const route = `${location.pathname}${location.search}${location.hash}`;
  const rememberedRoute = session.data?.last ?? session.data?.tabs.at(-1)?.path;
  const destination = chosenPage === 'last' ? rememberedRoute : chosenPage;
  const entry =
    typeof destination === 'string' && navigation.find(({ path }) => path === pathOf(destination));

  useEffect(() => {
    if (settled || general.isPending || (chosenPage === 'last' && session.isPending)) return;
    const atHome = route === '/' && location.key === initialLocation.current;
    if (redirecting.current && atHome) return;
    // A saved plugin route cannot be resolved until its navigation entry exists.
    if (atHome && installed.isPending && (destination !== '/' || session.data?.tabs.length)) return;
    const tabs = session.data?.tabs.filter(
      (tab) =>
        typeof tab?.path === 'string' && navigation.some(({ path }) => path === pathOf(tab.path)),
    );
    if (tabs?.length) useAppStore.getState().setTabs(tabs);
    if (
      atHome &&
      entry &&
      destination &&
      destination !== '/' &&
      (!entry.plugin || installed.data?.some(({ id, enabled }) => id === entry.plugin && enabled))
    ) {
      redirecting.current = true;
      navigate(destination, { replace: true });
      return;
    }
    applied = true;
    setSettled(true);
  }, [
    settled,
    general.isPending,
    chosenPage,
    session.isPending,
    session.data,
    route,
    location.key,
    entry,
    destination,
    installed.isPending,
    installed.data,
    navigation,
    navigate,
  ]);

  useEffect(() => {
    if (!isTauri()) return;
    return registerSave('startup-page', () => pageWrite);
  }, []);

  useEffect(() => {
    if (
      useAppStore.getState().tour ||
      !isTauri() ||
      !settled ||
      lastWritten.current === route ||
      !navigation.some(({ path }) => path === location.pathname)
    )
      return;
    lastWritten.current = route;
    pageWrite = pageWrite
      .catch(() => {})
      .then(async () => {
        await settings.set('ui.lastPage', route);
      });
    void pageWrite.catch((error) => {
      if (lastWritten.current === route) lastWritten.current = null;
      console.error(error);
    });
  }, [settled, location.pathname, route, navigation]);

  return settled;
}

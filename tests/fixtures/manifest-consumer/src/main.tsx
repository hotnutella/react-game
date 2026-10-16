import { useEffect } from 'react';
import { render, Scene, Sprite, Text } from 'react-game';
import {
  useGameManifest,
  type GameManifestAssets,
} from '../public/manifests/manifestTypes';

type ParcelTexture = GameManifestAssets['parcel'];
// @ts-expect-error Generated assets must reject keys missing from the manifest.
type MissingTexture = GameManifestAssets['missing'];

const canvas = document.querySelector<HTMLCanvasElement>('#game');
if (!canvas) throw new Error('The manifest fixture requires a canvas.');
const gameCanvas = canvas;
const manifestPath = new URLSearchParams(window.location.search).get('manifest') ?? undefined;

function ManifestDemo() {
  const { assets, loading, error, progress } = useGameManifest(manifestPath);
  const texture: ParcelTexture | undefined = assets.parcel;
  useEffect(() => {
    gameCanvas.dataset.status = error ? 'error' : loading ? 'loading' : 'ready';
    gameCanvas.dataset.texture = texture ?? '';
    gameCanvas.dataset.loaded = String(progress.loaded);
    gameCanvas.dataset.total = String(progress.total);
    gameCanvas.dataset.error = error?.message ?? '';
  }, [texture, loading, error, progress.loaded, progress.total]);

  return <>
    <Text x={24} y={20} width={430} height={36} fontSize={26} color="#e8f4ff"
      text="Portable manifest" />
    <Text x={24} y={64} width={430} height={28} fontSize={18} color="#9edcc4"
      text={error ? error.message : loading ? 'Loading local asset...' : 'Manifest loaded: 1 local SVG'} />
    {!loading && texture && <Sprite x={24} y={112} width={128} height={128} texture={texture} />}
    <Text x={180} y={142} width={270} height={72} fontSize={17} color="#e8f4ff"
      text="The same package and generated hook run at root and nested URLs." />
  </>;
}

const root = render(
  <Scene width={480} height={272} backgroundColor="#102a3b"><ManifestDemo /></Scene>,
  gameCanvas,
);
window.addEventListener('pagehide', () => root.unmount(), { once: true });

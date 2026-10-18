import { useState, type ReactNode } from 'react';
import { Button, Layer, Panel, Scene, Text, useDiagnosticSnapshot, useImagePreload } from 'react-game';
import { HARBOR_IMAGE_REQUESTS } from './harbor-assets';

function LoadingDiagnostics({ images }: { images: ReturnType<typeof useImagePreload> }) {
  useDiagnosticSnapshot(() => ({
    phase: 'loading-assets',
    images: {
      status: images.status, total: images.total, settled: images.settled, loaded: images.loaded,
      failed: images.failed, requiredFailed: images.requiredFailed, optionalFailed: images.optionalFailed,
      progress: images.progress,
      failures: images.resources.filter(resource => resource.status === 'error')
        .map(resource => ({ url: resource.url, required: resource.required,
          attempt: resource.attempt, error: resource.error ?? 'Image could not load.' })),
    },
  }), [images]);
  return null;
}

/** Retain the preload owner while the harbor is mounted so its sprites share loaded images. */
export function HarborAssetGate({ width, height, title, children }:
  { width: number; height: number; title: string; children: ReactNode }) {
  const images = useImagePreload(HARBOR_IMAGE_REQUESTS);
  const [continueWithoutGulls, setContinueWithoutGulls] = useState(false);
  if (images.status === 'ready' && (images.optionalFailed === 0 || continueWithoutGulls)) {
    return <>{children}</>;
  }

  const requiredFailure = images.requiredFailed > 0;
  const optionalFailure = images.status === 'ready' && images.optionalFailed > 0;
  const loading = images.status === 'loading';
  const cardWidth = Math.min(480, width - 28);
  const cardHeight = 284;
  const contentWidth = cardWidth - 36;
  const heading = loading ? 'Opening the harbor…' : requiredFailure
    ? 'Harbor artwork unavailable' : optionalFailure ? 'A little less wildlife' : 'Loading stopped';
  const detail = loading ? 'Preparing the harbor, crew, and cargo. Your saved progress will open when the artwork is ready.'
    : requiredFailure ? 'Required artwork is missing. Check your connection and retry to open the harbor.'
      : optionalFailure ? 'All required artwork is ready. Gulls could not load. Continue without birds, or retry to restore them.'
        : 'The image loading session has ended. Reopen the page to start a new session.';
  const counts = `${images.settled} / ${images.total} checked · ${images.loaded} loaded · ${images.failed} failed`;
  const retry = () => {
    setContinueWithoutGulls(false);
    images.retry();
  };

  return <>
    <LoadingDiagnostics images={images} />
    <Layer name="ui" cameraAffected={false}>
    <Scene width={width} height={height} backgroundColor="#071523">
      <Panel x={(width - cardWidth) / 2} y={(height - cardHeight) / 2}
        width={cardWidth} height={cardHeight} fill="#101f2b" borderColor="#665f4d" radius={10}>
        <Text x={18} y={18} width={contentWidth} height={28} text={title}
          fontFamily="Georgia, serif" fontSize={24} color="#f2e9ce" />
        <Text x={18} y={58} width={contentWidth} height={23} text={heading}
          fontSize={16} fontWeight={700} color={requiredFailure ? '#f0ba9b' : '#e7bd74'} />
        <Text x={18} y={92} width={contentWidth} height={54} text={detail}
          fontSize={12} lineHeight={17} color="#acb9b5" />
        <Panel x={18} y={158} width={contentWidth} height={7} fill="#263842" radius={3} />
        {images.progress > 0 && <Panel x={18} y={158} width={contentWidth * images.progress}
          height={7} fill={requiredFailure ? '#d38e70' : '#e7bd74'} radius={3} />}
        <Text x={18} y={179} width={contentWidth} height={18} text={counts}
          fontSize={11} color="#acb9b5" />
        {!loading && (requiredFailure || optionalFailure) && <Button x={18} y={216}
          width={optionalFailure ? (contentWidth - 10) / 2 : contentWidth} height={44}
          label="Retry images" onPress={retry} fill="#e7bd74" hoverFill="#f4d39a"
          pressedFill="#c29a58" color="#222b29" fontSize={13} fontWeight={700} radius={5} />}
        {optionalFailure && <Button x={28 + (contentWidth - 10) / 2} y={216}
          width={(contentWidth - 10) / 2} height={44} label="Continue"
          onPress={() => setContinueWithoutGulls(true)} fill="#263842" hoverFill="#364d56"
          pressedFill="#1b2e38" color="#f2e9ce" fontSize={13} fontWeight={700} radius={5} />}
      </Panel>
    </Scene>
    </Layer>
  </>;
}

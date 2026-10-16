// Auto-generated from JSON manifests. Do not edit manually.

import { useManifest as useManifestImpl } from 'react-game';

export interface Level1ManifestAssets {
  "coin": string;
  "door": string;
  "key": string;
  "platform": string;
  "spike": string;
}

export interface MyManifestAssets {
  "background": string;
  "door": string;
  "enemy": string;
  "hero": string;
  "sample_icon": string;
}

export interface UiManifestAssets {
  "button_primary": string;
  "button_secondary": string;
  "close_icon": string;
  "menu_background": string;
}

export function useLevel1Manifest(manifestPath: string = "./manifests/level-1-manifest.json") {
  return useManifestImpl<Level1ManifestAssets>(manifestPath);
}

export function useMyManifest(manifestPath: string = "./manifests/my_manifest.json") {
  return useManifestImpl<MyManifestAssets>(manifestPath);
}

export function useUiManifest(manifestPath: string = "./manifests/ui_manifest.json") {
  return useManifestImpl<UiManifestAssets>(manifestPath);
}

export type ManifestTypes = {
  "level-1-manifest": Level1ManifestAssets;
  "my_manifest": MyManifestAssets;
  "ui_manifest": UiManifestAssets;
};

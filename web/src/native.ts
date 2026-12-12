import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

/** 原生选择器返回的文件（content:// URI，不复制、不读入内存） */
export interface NativeFile {
  uri: string;
  name: string;
  size: number;
  mimeType: string;
}

export interface SharedItems {
  files: NativeFile[];
  text: string;
}

interface LanDropPlugin {
  pickMedia(options?: { multiple?: boolean }): Promise<{ files: NativeFile[] }>;
  pickFiles(options?: { multiple?: boolean }): Promise<{ files: NativeFile[] }>;
  upload(options: {
    uploadId: string;
    url: string;
    token: string;
    uri: string;
    name: string;
    mimeType: string;
    size: number;
    caption?: string;
    thumbnail?: boolean;
  }): Promise<{ status: number; body: string; bytes: number }>;
  cancelUpload(options: { uploadId: string }): Promise<void>;
  download(options: {
    url: string;
    token: string;
    fileName: string;
    mimeType: string;
  }): Promise<{ id: number; folder: string }>;
  getSharedItems(): Promise<SharedItems>;
  setSystemBars(options: { dark: boolean }): Promise<void>;
  addListener(
    eventName: 'uploadProgress',
    listener: (ev: { uploadId: string; loaded: number; total: number }) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'shareReceived',
    listener: (ev: SharedItems) => void
  ): Promise<PluginListenerHandle>;
}

export const LanDropNative = registerPlugin<LanDropPlugin>('LanDrop');

/** 当前是否运行在带 LanDrop 原生插件的安卓客户端中 */
export function hasNativeBridge(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('LanDrop');
  } catch {
    return false;
  }
}

/** content:// URI 转为 WebView 可加载的地址，用于待发送文件的预览 */
export function nativePreviewUrl(uri: string): string {
  return Capacitor.convertFileSrc(uri);
}

export interface Category {
  id: string;
  name: string;
  color: string;
  sort_order: number;
  created_at: number;
}

export interface MessagePreview {
  id: string;
  type: 'text' | 'image' | 'video' | 'audio' | 'file';
  content: string;
  file_name: string | null;
  sender_name: string;
  created_at: number;
}

export interface Conversation {
  id: string;
  name: string;
  icon: string;
  category_id: string | null;
  category_name: string | null;
  category_color: string | null;
  pinned: boolean;
  description: string;
  last_message_at: number;
  created_at: number;
  message_count?: number;
  file_count?: number;
  last_message?: MessagePreview | null;
}

export interface Message {
  id: string;
  conversation_id: string;
  type: 'text' | 'image' | 'video' | 'audio' | 'file';
  content: string;
  file_name: string | null;
  file_path: string | null;
  file_size: number;
  mime_type: string | null;
  thumb_path?: string | null;
  media_width?: number;
  media_height?: number;
  media_duration?: number;
  sender_device_id: string | null;
  sender_name: string;
  sender_type: 'phone' | 'tablet' | 'desktop';
  created_at: number;
}

export interface SearchResult extends Message {
  conversation_name: string;
  conversation_icon: string;
}

export interface DeviceInfo {
  id: string;
  name: string;
  type: 'phone' | 'tablet' | 'desktop';
  ip?: string;
  user_agent?: string;
  trusted?: boolean;
  is_host?: boolean;
  isHost?: boolean;
  online?: boolean;
  last_seen_at?: number;
  created_at?: number;
}

export interface AuthStatus {
  authenticated: boolean;
  isHost: boolean;
  authMode: 'trusted' | 'open';
  hostName: string;
  serverId?: string;
  canOpenFolder?: boolean;
  token?: string;
  device?: DeviceInfo;
  suggestedDeviceName?: string;
  suggestedDeviceType?: 'phone' | 'tablet' | 'desktop';
}

export interface LanAddress {
  interface: string;
  address: string;
  priority: number;
}

export interface ServerInfo {
  port: number;
  hostName: string;
  serverId?: string;
  authMode: 'trusted' | 'open';
  pairCode: string;
  storageDir: string;
  addresses: LanAddress[];
  selectedIp: string;
  baseUrl: string;
  pairUrl: string;
  qrDataUrl: string;
  isHost: boolean;
  canOpenFolder: boolean;
}

export interface ServerStats {
  conversationCount: number;
  messageCount: number;
  fileCount: number;
  totalBytes: number;
}

export interface DiscoveredServer {
  url: string;
  ip: string;
  port: number;
  serverId?: string;
  hostName: string;
  authMode?: string;
  addresses?: string[];
}

export interface SaveDirectoryInfo {
  uri: string | null;
  displayPath: string;
  isCustom: boolean;
  valid: boolean;
  saveMediaToGallery: boolean;
  subfolderByConversation: boolean;
}

export type DownloadStatus = 'queued' | 'downloading' | 'completed' | 'failed' | 'cancelled';

export interface DownloadTask {
  id: string;
  messageId: string;
  fileName: string;
  mimeType: string;
  conversationName?: string;
  totalBytes: number;
  loadedBytes: number;
  percent: number;
  speedBytesPerSec: number;
  status: DownloadStatus;
  uri?: string;
  displayPath?: string;
  error?: string;
  startedAt: number;
  updatedAt: number;
}

export interface UploadTask {
  id: string;
  fileCount: number;
  currentFileName?: string;
  loadedBytes: number;
  totalBytes: number;
  percent: number;
  speedBytesPerSec: number;
  status: 'preparing' | 'uploading' | 'completed' | 'failed' | 'cancelled';
  error?: string;
}

export interface NetworkInfo {
  connected: boolean;
  isWifi: boolean;
  isVpn: boolean;
  localIp: string | null;
  localIps: string[];
}

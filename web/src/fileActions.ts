import { getDeviceToken, getFileUrl, getRawDownloadUrl } from './api';
import { hasNativeBridge, LanDropNative } from './native';
import type { Message } from './types';

/**
 * 保存消息里的文件到本机。
 * - 安卓客户端：交给系统下载管理器（后台下载、通知栏显示进度；图片进相册 Pictures/LanDrop，视频进 Movies/LanDrop）
 * - 浏览器 / 桌面端：触发浏览器下载
 */
export async function saveMessageFile(msg: Message, notify: (text: string) => void) {
  if (!msg.file_path) return;
  const fileName = msg.file_name || 'file';

  if (hasNativeBridge()) {
    try {
      const mime = msg.mime_type || 'application/octet-stream';
      await LanDropNative.download({
        url: getRawDownloadUrl(msg.id),
        token: getDeviceToken(),
        fileName,
        mimeType: mime,
      });
      const where = mime.startsWith('image/')
        ? '相册（Pictures/LanDrop）'
        : mime.startsWith('video/')
          ? '相册（Movies/LanDrop）'
          : '下载（Download/LanDrop）';
      notify(`正在保存到${where}，可在通知栏查看进度`);
    } catch (err: any) {
      notify(err?.message || '保存失败');
    }
    return;
  }

  const a = document.createElement('a');
  a.href = getFileUrl(msg.id, true);
  a.download = fileName;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/** 批量保存（安卓端逐个交给下载管理器） */
export async function saveMessageFiles(msgs: Message[], notify: (text: string) => void) {
  if (msgs.length === 0) return;
  if (!hasNativeBridge()) {
    for (const m of msgs) {
      await saveMessageFile(m, () => {});
      await new Promise((r) => setTimeout(r, 300));
    }
    notify(`已开始下载 ${msgs.length} 个文件`);
    return;
  }
  let ok = 0;
  for (const m of msgs) {
    try {
      await LanDropNative.download({
        url: getRawDownloadUrl(m.id),
        token: getDeviceToken(),
        fileName: m.file_name || 'file',
        mimeType: m.mime_type || 'application/octet-stream',
      });
      ok += 1;
    } catch (_) {}
  }
  notify(ok === msgs.length ? `已开始保存 ${ok} 个文件到相册 / 下载目录` : `已开始保存 ${ok}/${msgs.length} 个文件`);
}

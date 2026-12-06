import { mountOfficeBuffer } from '@dsh-web/ui/office-buffer';

/**
 * 挂载审计成果 DOCX 受控版本锁编辑器（底层复用底座 @dsh-web/ui 与 dsh-univer-office@0.6.2）。
 * 缓冲文件隔离于宿主瞬态目录，仅在显式调用 flush()/save() 时导出最新 DOCX 字节交由宿主 ETag/If-Match 校验落盘。
 */
export async function mount(container, options = {}) {
  return mountOfficeBuffer(container, options);
}

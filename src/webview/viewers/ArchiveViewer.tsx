// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import { useEffect, useState } from 'react';
import type { ArchiveEntryInfo, ArchivePayload } from '../../core/protocol';
import { getVsCodeApi, onHostMessage } from '../vscodeApi';

interface Props {
  payload: ArchivePayload;
  canEdit: boolean;
}

export default function ArchiveViewer({ payload, canEdit }: Props) {
  const [entriesList, setEntriesList] = useState<ArchiveEntryInfo[]>(payload.entries);
  const [filter, setFilter] = useState('');
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [passwordInput, setPasswordInput] = useState('');
  const [preview, setPreview] = useState<{
    entryPath: string;
    contentType: 'text' | 'image' | 'binary';
    content: string;
    truncated?: boolean;
    passwordRequired?: boolean;
    wrongPassword?: boolean;
  } | null>(null);

  useEffect(() => {
    setEntriesList(payload.entries);
    setSelectedPath(null);
    setPreview(null);
    setPasswordInput('');
  }, [payload]);

  useEffect(() => {
    return onHostMessage((msg) => {
      if (msg.type === 'archiveFilePreview') {
        setPreview({
          entryPath: msg.entryPath,
          contentType: msg.contentType,
          content: msg.content,
          truncated: msg.truncated,
          passwordRequired: msg.passwordRequired,
          wrongPassword: msg.wrongPassword,
        });
      } else if (msg.type === 'archiveUpdated') {
        setEntriesList(msg.entries);
        setSelectedPath(null);
        setPreview(null);
      }
    });
  }, []);

  const openEntry = (entryPath: string, password?: string) => {
    setSelectedPath(entryPath);
    setPreview(null);
    getVsCodeApi().postMessage({
      type: 'requestArchiveEntry',
      requestId: `${entryPath}-${Date.now()}`,
      entryPath,
      password,
    });
  };

  const handlePasswordSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPath || !passwordInput) return;
    const pw = passwordInput;
    setPasswordInput(''); // Clear immediately from React state
    openEntry(selectedPath, pw);
  };

  const q = filter.trim().toLowerCase();
  const entries = q ? entriesList.filter((e) => e.path.toLowerCase().includes(q)) : entriesList;

  return (
    <div className="ufv-split">
      <div className="ufv-list-pane">
        <div className="ufv-sheet-bar">
          <input
            className="ufv-input ufv-formula-input"
            placeholder="Lọc file…"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          <span className="ufv-badge">{entries.length}</span>
        </div>
        <div className="ufv-sheet-bar">
          {canEdit && (
            <button
              className="ufv-btn ufv-btn-primary"
              onClick={() => getVsCodeApi().postMessage({ type: 'archiveMutate', op: 'addFromDisk' })}
            >
              + Thêm file
            </button>
          )}
          <button
            className="ufv-btn"
            onClick={() => getVsCodeApi().postMessage({ type: 'archiveMutate', op: 'extractAll' })}
          >
            Giải nén hết
          </button>
        </div>

        {entries.map((entry) => (
          <button
            key={entry.path}
            className={`ufv-entry-btn ${selectedPath === entry.path ? 'ufv-btn-active' : ''}`}
            disabled={entry.isDirectory}
            onClick={() => openEntry(entry.path)}
          >
            <span>
              {entry.isEncrypted ? '🔒 ' : ''}
              {entry.path}
            </span>
            <span className="ufv-badge">
              {entry.isEncrypted && entry.encryptionMethod && entry.encryptionMethod !== 'none'
                ? `${entry.encryptionMethod.toUpperCase()} · `
                : ''}
              {formatBytes(entry.uncompressedSize)}
            </span>
          </button>
        ))}
      </div>

      <div className="ufv-preview-pane">
        {!selectedPath && <p className="ufv-meta-muted">Chọn một file bên trái để xem trước, giải nén, đổi tên hoặc xóa.</p>}
        {selectedPath && (
          <div className="ufv-sheet-bar">
            <strong>{selectedPath}</strong>
            <div className="ufv-spacer" />
            <button
              className="ufv-btn"
              onClick={() =>
                getVsCodeApi().postMessage({
                  type: 'archiveMutate',
                  op: 'extractEntry',
                  entryPath: selectedPath,
                })
              }
            >
              Giải nén
            </button>
            {canEdit && (
              <>
                <button
                  className="ufv-btn ufv-btn-ghost"
                  onClick={() => {
                    const next = window.prompt('Đổi tên thành:', selectedPath);
                    if (next && next !== selectedPath) {
                      getVsCodeApi().postMessage({
                        type: 'archiveMutate',
                        op: 'rename',
                        entryPath: selectedPath,
                        newPath: next,
                      });
                    }
                  }}
                >
                  Đổi tên
                </button>
                <button
                  className="ufv-btn ufv-btn-ghost ufv-btn-danger"
                  onClick={() => {
                    if (window.confirm(`Xóa "${selectedPath}" khỏi file nén?`)) {
                      getVsCodeApi().postMessage({
                        type: 'archiveMutate',
                        op: 'delete',
                        entryPath: selectedPath,
                      });
                    }
                  }}
                >
                  Xóa
                </button>
              </>
            )}
          </div>
        )}
        {selectedPath && !preview && <p className="ufv-meta-muted">Đang mở {selectedPath}…</p>}

        {preview?.passwordRequired && (
          <div className="ufv-info-card ufv-pw-card">
            <h4>🔒 File này được bảo vệ bằng mật khẩu</h4>
            <p className="ufv-meta-muted">
              Mật khẩu chỉ dùng tạm trong bộ nhớ để giải mã xem trước và không bao giờ lưu ra đĩa hay log.
            </p>
            {preview.wrongPassword && (
              <div className="ufv-error-box">Mật khẩu không đúng hoặc dữ liệu bị thay đổi.</div>
            )}
            <form className="ufv-pw-form" onSubmit={handlePasswordSubmit}>
              <input
                type="password"
                className="ufv-input ufv-formula-input"
                autoFocus
                placeholder="Nhập mật khẩu file ZIP…"
                value={passwordInput}
                onChange={(e) => setPasswordInput(e.target.value)}
              />
              <button type="submit" className="ufv-btn ufv-btn-primary">
                Giải mã xem thử
              </button>
            </form>
          </div>
        )}

        {preview && !preview.passwordRequired && (
          <div>
            {preview.contentType === 'image' ? (
              <img className="ufv-svg-img" src={preview.content} alt={preview.entryPath} />
            ) : (
              <pre className="ufv-code-pre">{preview.content}</pre>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

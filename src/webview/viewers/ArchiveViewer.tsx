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
  const [preview, setPreview] = useState<{
    entryPath: string;
    contentType: 'text' | 'image' | 'binary';
    content: string;
    truncated?: boolean;
  } | null>(null);

  useEffect(() => {
    setEntriesList(payload.entries);
    setSelectedPath(null);
    setPreview(null);
  }, [payload]);

  useEffect(() => {
    return onHostMessage((msg) => {
      if (msg.type === 'archiveFilePreview') {
        setPreview({
          entryPath: msg.entryPath,
          contentType: msg.contentType,
          content: msg.content,
          truncated: msg.truncated,
        });
      } else if (msg.type === 'archiveUpdated') {
        setEntriesList(msg.entries);
        setSelectedPath(null);
        setPreview(null);
      }
    });
  }, []);

  const openEntry = (entryPath: string) => {
    setSelectedPath(entryPath);
    setPreview(null);
    getVsCodeApi().postMessage({
      type: 'requestArchiveEntry',
      requestId: `${entryPath}-${Date.now()}`,
      entryPath,
    });
  };

  const q = filter.trim().toLowerCase();
  const entries = q ? entriesList.filter((e) => e.path.toLowerCase().includes(q)) : entriesList;

  return (
    <div className="ufv-split">
      <div className="ufv-list-pane">
        <div className="ufv-sheet-bar">
          <input
            className="ufv-input"
            placeholder="Filter entries..."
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
              + Add Files
            </button>
          )}
          <button
            className="ufv-btn"
            onClick={() => getVsCodeApi().postMessage({ type: 'archiveMutate', op: 'extractAll' })}
          >
            Extract All
          </button>
        </div>

        {entries.map((entry) => (
          <button
            key={entry.path}
            className={`ufv-entry-btn ${selectedPath === entry.path ? 'ufv-btn-active' : ''}`}
            disabled={entry.isDirectory}
            onClick={() => openEntry(entry.path)}
          >
            <span>{entry.path}</span>
            <span className="ufv-badge">{formatBytes(entry.uncompressedSize)}</span>
          </button>
        ))}
      </div>

      <div className="ufv-preview-pane">
        {!selectedPath && <p>Select an entry on the left to inspect, extract, rename, or delete.</p>}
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
              Extract File
            </button>
            {canEdit && (
              <>
                <button
                  className="ufv-btn"
                  onClick={() => {
                    const next = window.prompt('Rename entry to:', selectedPath);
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
                  Rename
                </button>
                <button
                  className="ufv-btn ufv-btn-danger"
                  onClick={() => {
                    if (window.confirm(`Delete "${selectedPath}" from archive?`)) {
                      getVsCodeApi().postMessage({
                        type: 'archiveMutate',
                        op: 'delete',
                        entryPath: selectedPath,
                      });
                    }
                  }}
                >
                  Delete
                </button>
              </>
            )}
          </div>
        )}
        {selectedPath && !preview && <p>Inspecting {selectedPath}…</p>}
        {preview && (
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

// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import { useEffect, useState } from 'react';
import type { TextPayload } from '../../core/protocol';
import { useI18n } from '../i18n';
import { getVsCodeApi } from '../vscodeApi';

interface Props {
  payload: TextPayload;
  canEdit: boolean;
}

const ENCODINGS = ['utf-8', 'utf-16le', 'utf-16be', 'win1252', 'win1258', 'shiftjis', 'euc-jp', 'gbk', 'big5'];

export default function TextViewer({ payload, canEdit }: Props) {
  const { t } = useI18n();
  const [editMode, setEditMode] = useState(false);
  const [draft, setDraft] = useState(payload.content);

  useEffect(() => {
    setDraft(payload.content);
  }, [payload]);

  return (
    <div>
      <div className="ufv-sheet-bar">
        <span className="ufv-badge">{t('text.linesBadge', { count: payload.lineCount })}</span>
        <label>
          {t('text.encodingLabel')}{' '}
          <select
            className="ufv-select"
            value={payload.encoding}
            onChange={(e) =>
              getVsCodeApi().postMessage({
                type: 'requestReload',
                forceEncoding: e.target.value,
              })
            }
          >
            {ENCODINGS.map((enc) => (
              <option key={enc} value={enc}>
                {enc}
              </option>
            ))}
          </select>
        </label>
        {canEdit && !payload.truncated && (
          <button
            className={`ufv-btn ${editMode ? 'ufv-btn-active' : ''}`}
            onClick={() => setEditMode((v) => !v)}
          >
            {editMode ? t('text.viewMode') : t('text.editText')}
          </button>
        )}
      </div>

      {editMode && canEdit ? (
        <textarea
          className="ufv-textarea-full"
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            getVsCodeApi().postMessage({ type: 'updateTextContent', content: e.target.value });
          }}
        />
      ) : (
        <pre className="ufv-code-pre">{draft}</pre>
      )}
    </div>
  );
}

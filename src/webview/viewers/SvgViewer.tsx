// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import { useEffect, useState } from 'react';
import type { SvgPayload } from '../../core/protocol';
import { getVsCodeApi } from '../vscodeApi';

interface Props {
  payload: SvgPayload;
  canEdit: boolean;
}

export default function SvgViewer({ payload, canEdit }: Props) {
  const [tab, setTab] = useState<'preview' | 'raw'>('preview');
  const [xmlDraft, setXmlDraft] = useState(payload.rawXml);

  useEffect(() => {
    setXmlDraft(payload.rawXml);
  }, [payload]);

  return (
    <div>
      <div className="ufv-sheet-bar">
        <button
          className={`ufv-btn ${tab === 'preview' ? 'ufv-btn-active' : ''}`}
          onClick={() => setTab('preview')}
        >
          Safe Preview (&lt;img&gt; isolated)
        </button>
        <button
          className={`ufv-btn ${tab === 'raw' ? 'ufv-btn-active' : ''}`}
          onClick={() => setTab('raw')}
        >
          {canEdit ? `Edit XML (${payload.encoding})` : `Raw XML (${payload.encoding})`}
        </button>
      </div>

      {tab === 'preview' ? (
        <div className="ufv-svg-stage">
          <img className="ufv-svg-img" src={payload.safeDataUri} alt="SVG Preview" />
        </div>
      ) : canEdit ? (
        <textarea
          className="ufv-textarea-full"
          value={xmlDraft}
          onChange={(e) => {
            setXmlDraft(e.target.value);
            getVsCodeApi().postMessage({ type: 'updateTextContent', content: e.target.value });
          }}
        />
      ) : (
        <pre className="ufv-code-pre">{payload.rawXml}</pre>
      )}
    </div>
  );
}

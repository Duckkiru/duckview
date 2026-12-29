// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import { useEffect, useState } from 'react';
import type { SvgPayload } from '../../core/protocol';
import { useI18n } from '../i18n';
import { getVsCodeApi } from '../vscodeApi';

interface Props {
  payload: SvgPayload;
  canEdit: boolean;
}

export default function SvgViewer({ payload, canEdit }: Props) {
  const { t } = useI18n();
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
          {t('svg.safePreview')}
        </button>
        <button
          className={`ufv-btn ${tab === 'raw' ? 'ufv-btn-active' : ''}`}
          onClick={() => setTab('raw')}
        >
          {canEdit
            ? t('svg.editXml', { encoding: payload.encoding })
            : t('svg.rawXml', { encoding: payload.encoding })}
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

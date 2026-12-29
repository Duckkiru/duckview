// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import { useEffect, useRef, useState } from 'react';
import type { MediaPayload } from '../../core/protocol';
import { useI18n } from '../i18n';
import { getVsCodeApi, onHostMessage } from '../vscodeApi';

interface Props {
  payload: MediaPayload;
}

export default function MediaViewer({ payload }: Props) {
  const { t } = useI18n();
  const [zoom, setZoom] = useState(1);
  const [rate, setRate] = useState(1);
  const mediaRef = useRef<HTMLMediaElement | null>(null);

  useEffect(() => {
    const unsub = onHostMessage((msg) => {
      if (msg.type === 'dispose' && mediaRef.current) {
        mediaRef.current.pause();
        mediaRef.current.removeAttribute('src');
        mediaRef.current.load();
      }
    });
    return unsub;
  }, []);

  useEffect(() => {
    if (mediaRef.current) {
      mediaRef.current.playbackRate = rate;
    }
  }, [rate]);

  const exifEntries = Object.entries(payload.exif);

  if (payload.mediaKind === 'image') {
    return (
      <div className="ufv-split-right">
        <div className="ufv-media-stage">
          <div className="ufv-sheet-bar">
            <button className="ufv-btn ufv-btn-ghost" onClick={() => setZoom((z) => Math.max(0.25, Number((z - 0.25).toFixed(2))))}>
              −
            </button>
            <span className="ufv-meta-muted">{Math.round(zoom * 100)}%</span>
            <button className="ufv-btn ufv-btn-ghost" onClick={() => setZoom((z) => Math.min(4, Number((z + 0.25).toFixed(2))))}>
              +
            </button>
            <button className="ufv-btn ufv-btn-ghost" onClick={() => setZoom(1)}>
              {t('common.fit')}
            </button>
            <span className="ufv-meta-muted">· {payload.mimeType}</span>
          </div>
          <div className="ufv-svg-stage">
            <img
              className="ufv-media-img"
              src={payload.srcUri}
              alt="Image Preview"
              style={{ transform: `scale(${zoom})`, transformOrigin: 'center center' }}
            />
          </div>
        </div>

        <aside className="ufv-hex-inspector">
          <h4>{t('media.imageInfoHeading')}</h4>
          <div className="ufv-kv"><span>MIME</span><span>{payload.mimeType}</span></div>
          <div className="ufv-kv"><span>{t('media.size')}</span><span>{payload.fileSize.toLocaleString()} B</span></div>
          {payload.exif.latitude && payload.exif.longitude && (
            <div className="ufv-gps-bar">
              <button
                className="ufv-btn ufv-btn-primary"
                onClick={() =>
                  getVsCodeApi().postMessage({
                    type: 'copyPlainText',
                    text: `${payload.exif.latitude}, ${payload.exif.longitude}`,
                    label: t('media.gpsLabel'),
                  })
                }
              >
                {t('media.copyGps', { lat: payload.exif.latitude, lon: payload.exif.longitude })}
              </button>
            </div>
          )}
          {exifEntries.length > 0 ? (
            exifEntries.map(([k, v]) => (
              <div key={k} className="ufv-kv">
                <span>{k}</span>
                <span>{v}</span>
              </div>
            ))
          ) : (
            <p className="ufv-meta-muted">{t('media.noExif')}</p>
          )}
        </aside>
      </div>
    );
  }

  return (
    <div className="ufv-center-state">
      <div className="ufv-media-card">
        <div className="ufv-sheet-bar">
          <span className="ufv-badge">{payload.mediaKind.toUpperCase()} · {payload.mimeType}</span>
          <div className="ufv-spacer" />
          <label className="ufv-meta-muted">
            {t('media.speed')}{' '}
            <select className="ufv-select" value={rate} onChange={(e) => setRate(Number(e.target.value))}>
              <option value={0.5}>0.5×</option>
              <option value={1}>1×</option>
              <option value={1.25}>1.25×</option>
              <option value={1.5}>1.5×</option>
              <option value={2}>2×</option>
            </select>
          </label>
        </div>

        {payload.mediaKind === 'video' ? (
          <video
            ref={(el) => {
              mediaRef.current = el;
            }}
            className="ufv-video"
            controls
            preload="metadata"
            src={payload.srcUri}
          />
        ) : (
          <audio
            ref={(el) => {
              mediaRef.current = el;
            }}
            className="ufv-audio"
            controls
            preload="metadata"
            src={payload.srcUri}
          />
        )}
        <p className="ufv-meta-muted">{t('media.streamedNote')}</p>
      </div>
    </div>
  );
}

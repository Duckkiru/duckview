// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import { useCallback, useEffect, useState } from 'react';

export type DialogState =
  | {
      kind: 'confirm';
      title: string;
      message?: string;
      confirmLabel: string;
      cancelLabel: string;
      danger?: boolean;
      onConfirm: () => void;
    }
  | {
      kind: 'prompt';
      title: string;
      defaultValue: string;
      placeholder?: string;
      confirmLabel: string;
      cancelLabel: string;
      onConfirm: (value: string) => void;
    };

export function useDialogModal() {
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const closeDialog = useCallback(() => setDialog(null), []);
  return { dialog, setDialog, closeDialog };
}

interface DialogModalProps {
  state: DialogState | null;
  onClose: () => void;
}

export function DialogModal({ state, onClose }: DialogModalProps) {
  const [val, setVal] = useState('');

  useEffect(() => {
    if (state?.kind === 'prompt') {
      setVal(state.defaultValue);
    }
  }, [state]);

  useEffect(() => {
    if (!state) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'Enter' && state.kind === 'confirm') {
        e.preventDefault();
        const fn = state.onConfirm;
        onClose();
        fn();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [state, onClose]);

  if (!state) return null;

  const handleSubmit = () => {
    if (state.kind === 'confirm') {
      const fn = state.onConfirm;
      onClose();
      fn();
      return;
    }
    const trimmed = val.trim();
    if (!trimmed) return;
    const fn = state.onConfirm;
    onClose();
    fn(trimmed);
  };

  return (
    <div className="ufv-modal-backdrop" onClick={onClose}>
      <div className="ufv-modal ufv-modal-sm" onClick={(e) => e.stopPropagation()}>
        <h3 className="ufv-modal-title">{state.title}</h3>
        {state.kind === 'confirm' && state.message && (
          <p className="ufv-modal-copy">{state.message}</p>
        )}
        {state.kind === 'prompt' && (
          <input
            className="ufv-input ufv-search-input-full"
            autoFocus
            value={val}
            placeholder={state.placeholder}
            onChange={(e) => setVal(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleSubmit();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              }
            }}
          />
        )}
        <div className="ufv-modal-actions">
          <button type="button" className="ufv-btn" onClick={onClose}>
            {state.cancelLabel}
          </button>
          <button
            type="button"
            className={`ufv-btn ${state.kind === 'confirm' && state.danger ? 'ufv-btn-danger' : 'ufv-btn-primary'}`}
            disabled={state.kind === 'prompt' && !val.trim()}
            onClick={handleSubmit}
          >
            {state.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

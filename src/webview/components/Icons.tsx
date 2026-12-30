// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

export type IconName =
  | 'eye'
  | 'edit'
  | 'lock'
  | 'unlock'
  | 'sun'
  | 'moon'
  | 'contrast'
  | 'check'
  | 'alert'
  | 'info'
  | 'close'
  | 'refresh'
  | 'copy'
  | 'download'
  | 'play'
  | 'stop'
  | 'fit'
  | 'bolt'
  | 'more'
  | 'external'
  | 'shield'
  | 'plus'
  | 'trash';

interface IconProps {
  name: IconName;
  className?: string;
}

export function Icon({ name, className }: IconProps) {
  const cls = className ? `ufv-icon ${className}` : 'ufv-icon';
  switch (name) {
    case 'eye':
      return (
        <svg className={cls} viewBox="0 0 16 16" aria-hidden="true">
          <path d="M1.5 8s2.4-4 6.5-4 6.5 4 6.5 4-2.4 4-6.5 4-6.5-4-6.5-4Z" />
          <circle cx="8" cy="8" r="1.8" />
        </svg>
      );
    case 'edit':
      return (
        <svg className={cls} viewBox="0 0 16 16" aria-hidden="true">
          <path d="M11.4 2.6a1.4 1.4 0 0 1 2 2L5.6 12.4 2.5 13.5l1.1-3.1 7.8-7.8Z" />
        </svg>
      );
    case 'lock':
      return (
        <svg className={cls} viewBox="0 0 16 16" aria-hidden="true">
          <rect x="3.2" y="7" width="9.6" height="6.8" rx="1.4" />
          <path d="M5.2 7V5.2a2.8 2.8 0 0 1 5.6 0V7" />
        </svg>
      );
    case 'unlock':
      return (
        <svg className={cls} viewBox="0 0 16 16" aria-hidden="true">
          <rect x="3.2" y="7" width="9.6" height="6.8" rx="1.4" />
          <path d="M5.2 7V5.2a2.8 2.8 0 0 1 5.3-1.2" />
        </svg>
      );
    case 'sun':
      return (
        <svg className={cls} viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="8" cy="8" r="2.7" />
          <path d="M8 1.6v1.6M8 12.8v1.6M1.6 8h1.6M12.8 8h1.6M3.5 3.5l1.1 1.1M11.4 11.4l1.1 1.1M12.5 3.5l-1.1 1.1M4.6 11.4l-1.1 1.1" />
        </svg>
      );
    case 'moon':
      return (
        <svg className={cls} viewBox="0 0 16 16" aria-hidden="true">
          <path d="M12.8 9.8A5.2 5.2 0 0 1 6.2 3.2a5.4 5.4 0 1 0 6.6 6.6Z" />
        </svg>
      );
    case 'contrast':
      return (
        <svg className={cls} viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="8" cy="8" r="5.6" />
          <path d="M8 2.4a5.6 5.6 0 0 0 0 11.2V2.4Z" className="ufv-icon-fill" />
        </svg>
      );
    case 'check':
      return (
        <svg className={cls} viewBox="0 0 16 16" aria-hidden="true">
          <path d="M3.2 8.4 6.5 11.7 12.8 4.6" />
        </svg>
      );
    case 'alert':
      return (
        <svg className={cls} viewBox="0 0 16 16" aria-hidden="true">
          <path d="M8 2.3 14 13H2L8 2.3Z" />
          <path d="M8 6.2v3.3M8 11.3v.2" />
        </svg>
      );
    case 'info':
      return (
        <svg className={cls} viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="8" cy="8" r="5.8" />
          <path d="M8 7.2v3.6M8 5v.2" />
        </svg>
      );
    case 'close':
      return (
        <svg className={cls} viewBox="0 0 16 16" aria-hidden="true">
          <path d="M4.2 4.2 11.8 11.8M11.8 4.2 4.2 11.8" />
        </svg>
      );
    case 'refresh':
      return (
        <svg className={cls} viewBox="0 0 16 16" aria-hidden="true">
          <path d="M13 8a5 5 0 1 1-1.4-3.5M13 2.8v2.5h-2.5" />
        </svg>
      );
    case 'copy':
      return (
        <svg className={cls} viewBox="0 0 16 16" aria-hidden="true">
          <rect x="5.5" y="5.5" width="7.5" height="8" rx="1.2" />
          <path d="M3.5 10.5H3a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1h6.5a1 1 0 0 1 1 1v.5" />
        </svg>
      );
    case 'download':
      return (
        <svg className={cls} viewBox="0 0 16 16" aria-hidden="true">
          <path d="M8 2.5v7.5M5.2 7.4 8 10.2l2.8-2.8M2.8 12.8h10.4" />
        </svg>
      );
    case 'play':
      return (
        <svg className={cls} viewBox="0 0 16 16" aria-hidden="true">
          <path d="M4.5 3.2 12.5 8l-8 4.8V3.2Z" />
        </svg>
      );
    case 'stop':
      return (
        <svg className={cls} viewBox="0 0 16 16" aria-hidden="true">
          <rect x="4" y="4" width="8" height="8" rx="1" />
        </svg>
      );
    case 'fit':
      return (
        <svg className={cls} viewBox="0 0 16 16" aria-hidden="true">
          <path d="M2.5 5.5V3a.5.5 0 0 1 .5-.5h2.5M10.5 2.5H13a.5.5 0 0 1 .5.5v2.5M13.5 10.5V13a.5.5 0 0 1-.5.5h-2.5M5.5 13.5H3a.5.5 0 0 1-.5-.5v-2.5" />
        </svg>
      );
    case 'bolt':
      return (
        <svg className={cls} viewBox="0 0 16 16" aria-hidden="true">
          <path d="M9 1.8 3.6 9h4l-.8 5.2L12.4 7h-4L9 1.8Z" />
        </svg>
      );
    case 'more':
      return (
        <svg className={cls} viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="3.5" cy="8" r="1.1" className="ufv-icon-fill" />
          <circle cx="8" cy="8" r="1.1" className="ufv-icon-fill" />
          <circle cx="12.5" cy="8" r="1.1" className="ufv-icon-fill" />
        </svg>
      );
    case 'external':
      return (
        <svg className={cls} viewBox="0 0 16 16" aria-hidden="true">
          <path d="M9.5 2.8h3.7v3.7M13.2 2.8 7.5 8.5M11.8 9.2v3.3a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V5.2a1 1 0 0 1 1-1h3.3" />
        </svg>
      );
    case 'shield':
      return (
        <svg className={cls} viewBox="0 0 16 16" aria-hidden="true">
          <path d="M8 1.8 13 3.8v4c0 3.2-2.1 5.4-5 6.4-2.9-1-5-3.2-5-6.4v-4L8 1.8Z" />
        </svg>
      );
    case 'plus':
      return (
        <svg className={cls} viewBox="0 0 16 16" aria-hidden="true">
          <path d="M8 3.2v9.6M3.2 8h9.6" />
        </svg>
      );
    case 'trash':
      return (
        <svg className={cls} viewBox="0 0 16 16" aria-hidden="true">
          <path d="M3 4.5h10M6 4.5V3.2h4v1.3M4.5 4.5l.6 8.3h5.8l.6-8.3M6.8 7v3.8M9.2 7v3.8" />
        </svg>
      );
  }
}

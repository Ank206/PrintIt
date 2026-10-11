import React from 'react';
import { Minus, Plus, Palette, Sliders, Tag, Copy } from 'lucide-react';
import { PrintQuality } from '@printit/shared';

interface ControlsCardProps {
  copies: number;
  onCopiesChange: (copies: number) => void;
  color: boolean;
  onColorChange: (color: boolean) => void;
  quality: PrintQuality;
  onQualityChange: (quality: PrintQuality) => void;
  includeNameStamp: boolean;
  onIncludeNameStampChange: (include: boolean) => void;
}

export const ControlsCard: React.FC<ControlsCardProps> = ({
  copies,
  onCopiesChange,
  color,
  onColorChange,
  quality,
  onQualityChange,
  includeNameStamp,
  onIncludeNameStampChange,
}) => {
  return (
    <div className="control-card">
      {/* Copies Selector */}
      <div className="control-row">
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Copy size={16} color="var(--accent-blue)" style={{ flexShrink: 0 }} />
            <span className="control-label">Copies</span>
          </div>
          <span className="control-hint">Number of sheets to print (max 5)</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
          <button
            type="button"
            onClick={() => onCopiesChange(Math.max(1, copies - 1))}
            disabled={copies <= 1}
            style={{
              width: '32px',
              height: '32px',
              borderRadius: 'var(--radius-sm)',
              border: '1px solid var(--border-subtle)',
              background: 'var(--bg-surface-elevated)',
              color: 'var(--text-primary)',
              cursor: copies > 1 ? 'pointer' : 'not-allowed',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Minus size={14} />
          </button>
          <span
            style={{
              minWidth: '28px',
              textAlign: 'center',
              fontWeight: 700,
              fontSize: '1rem',
            }}
          >
            {copies}
          </span>
          <button
            type="button"
            onClick={() => onCopiesChange(Math.min(5, copies + 1))}
            disabled={copies >= 5}
            style={{
              width: '32px',
              height: '32px',
              borderRadius: 'var(--radius-sm)',
              border: '1px solid var(--border-subtle)',
              background: 'var(--bg-surface-elevated)',
              color: 'var(--text-primary)',
              cursor: copies < 5 ? 'pointer' : 'not-allowed',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Plus size={14} />
          </button>
        </div>
      </div>

      {/* Coloured Toggle Switch */}
      <div className="control-row">
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Palette size={16} color="var(--accent-emerald)" style={{ flexShrink: 0 }} />
            <span className="control-label">Full Color</span>
          </div>
          <span className="control-hint">
            {color ? 'Full color photo output' : 'Black & White grayscale output'}
          </span>
        </div>
        <label className="toggle-switch" style={{ flexShrink: 0 }}>
          <input
            type="checkbox"
            checked={color}
            onChange={(e) => onColorChange(e.target.checked)}
          />
          <span className="toggle-slider" />
        </label>
      </div>

      {/* Print Quality */}
      <div className="control-row">
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Sliders size={16} color="var(--accent-amber)" style={{ flexShrink: 0 }} />
            <span className="control-label">Print Quality</span>
          </div>
          <span className="control-hint">CUPS resolution mode</span>
        </div>
        <select
          value={quality}
          onChange={(e) => onQualityChange(e.target.value as PrintQuality)}
          style={{
            background: 'var(--bg-surface-elevated)',
            border: '1px solid var(--border-subtle)',
            borderRadius: 'var(--radius-sm)',
            padding: '6px 10px',
            color: 'var(--text-primary)',
            fontSize: '0.82rem',
            fontWeight: 600,
            cursor: 'pointer',
            outline: 'none',
            maxWidth: '145px',
            flexShrink: 0,
          }}
        >
          <option value="draft">Draft (Fast)</option>
          <option value="normal">Normal (Standard)</option>
          <option value="high">High (Photo 300 DPI)</option>
        </select>
      </div>

      {/* Name Stamp Margin Footer Toggle Switch */}
      <div className="control-row">
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Tag size={16} color="var(--accent-rose)" style={{ flexShrink: 0 }} />
            <span className="control-label">Name Footer Stamp</span>
          </div>
          <span className="control-hint">Print your name on sheet margin</span>
        </div>
        <label className="toggle-switch" style={{ flexShrink: 0 }}>
          <input
            type="checkbox"
            checked={includeNameStamp}
            onChange={(e) => onIncludeNameStampChange(e.target.checked)}
          />
          <span className="toggle-slider" />
        </label>
      </div>
    </div>
  );
};

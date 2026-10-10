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
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Copy size={16} color="var(--accent-blue)" />
            <span className="control-label">Copies</span>
          </div>
          <span className="control-hint">Number of sheets to print (max 5)</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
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

      {/* Coloured Toggle */}
      <div className="control-row">
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Palette size={16} color="var(--accent-emerald)" />
            <span className="control-label">Colored</span>
          </div>
          <span className="control-hint">Full color vs. Black & White</span>
        </div>
        <div style={{ display: 'flex', background: 'var(--bg-surface-elevated)', borderRadius: 'var(--radius-sm)', padding: '2px' }}>
          <button
            type="button"
            onClick={() => onColorChange(true)}
            style={{
              padding: '6px 14px',
              border: 'none',
              borderRadius: 'var(--radius-sm)',
              background: color ? 'var(--accent-emerald)' : 'transparent',
              color: color ? '#fff' : 'var(--text-secondary)',
              fontWeight: 600,
              fontSize: '0.85rem',
              cursor: 'pointer',
              transition: 'all 0.2s ease',
            }}
          >
            Yes
          </button>
          <button
            type="button"
            onClick={() => onColorChange(false)}
            style={{
              padding: '6px 14px',
              border: 'none',
              borderRadius: 'var(--radius-sm)',
              background: !color ? 'var(--accent-blue)' : 'transparent',
              color: !color ? '#fff' : 'var(--text-secondary)',
              fontWeight: 600,
              fontSize: '0.85rem',
              cursor: 'pointer',
              transition: 'all 0.2s ease',
            }}
          >
            No
          </button>
        </div>
      </div>

      {/* Print Quality */}
      <div className="control-row">
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Sliders size={16} color="var(--accent-amber)" />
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
            fontSize: '0.85rem',
            fontWeight: 600,
            cursor: 'pointer',
            outline: 'none',
          }}
        >
          <option value="draft">Draft (Fast)</option>
          <option value="normal">Normal (Standard)</option>
          <option value="high">High (Photo 300 DPI)</option>
        </select>
      </div>

      {/* Name Stamp Margin Footer Toggle */}
      <div className="control-row">
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Tag size={16} color="var(--accent-rose)" />
            <span className="control-label">Name Footer Stamp</span>
          </div>
          <span className="control-hint">Print your name on sheet margin</span>
        </div>
        <label style={{ position: 'relative', display: 'inline-block', width: '44px', height: '24px', cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={includeNameStamp}
            onChange={(e) => onIncludeNameStampChange(e.target.checked)}
            style={{ opacity: 0, width: 0, height: 0 }}
          />
          <span
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              backgroundColor: includeNameStamp ? 'var(--accent-emerald)' : 'rgba(255, 255, 255, 0.1)',
              borderRadius: '24px',
              transition: 'all 0.2s ease',
            }}
          >
            <span
              style={{
                position: 'absolute',
                height: '18px',
                width: '18px',
                left: includeNameStamp ? '23px' : '3px',
                bottom: '3px',
                backgroundColor: 'white',
                borderRadius: '50%',
                transition: 'all 0.2s ease',
              }}
            />
          </span>
        </label>
      </div>
    </div>
  );
};

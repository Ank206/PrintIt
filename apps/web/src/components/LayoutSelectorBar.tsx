import React from 'react';
import { LayoutType } from '@printit/shared';

interface LayoutSelectorBarProps {
  currentLayout: LayoutType;
  onSelectLayout: (layout: LayoutType) => void;
}

export const LayoutSelectorBar: React.FC<LayoutSelectorBarProps> = ({
  currentLayout,
  onSelectLayout,
}) => {
  return (
    <div className="layout-selector-bar">
      {/* 1-on-1 */}
      <div
        className={`layout-option-card ${currentLayout === '1-on-1' ? 'selected' : ''}`}
        onClick={() => onSelectLayout('1-on-1')}
      >
        <div className="layout-icon-preview" style={{ gridTemplateRows: '1fr' }}>
          <div style={{ background: 'currentColor', opacity: 0.35, borderRadius: '2px' }} />
        </div>
        <span className="layout-label">1 on 1</span>
      </div>

      {/* 2-on-1 */}
      <div
        className={`layout-option-card ${currentLayout === '2-on-1' ? 'selected' : ''}`}
        onClick={() => onSelectLayout('2-on-1')}
      >
        <div className="layout-icon-preview" style={{ gridTemplateRows: '1fr 1fr' }}>
          <div style={{ background: 'currentColor', opacity: 0.35, borderRadius: '2px' }} />
          <div style={{ background: 'currentColor', opacity: 0.35, borderRadius: '2px' }} />
        </div>
        <span className="layout-label">2 on 1</span>
      </div>

      {/* 3-on-1 (Wireframe Split: 2 top, 1 bottom) */}
      <div
        className={`layout-option-card ${currentLayout === '3-on-1' ? 'selected' : ''}`}
        onClick={() => onSelectLayout('3-on-1')}
      >
        <div className="layout-icon-preview" style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '2px', height: '50%' }}>
            <div style={{ background: 'currentColor', opacity: 0.35, borderRadius: '2px' }} />
            <div style={{ background: 'currentColor', opacity: 0.35, borderRadius: '2px' }} />
          </div>
          <div style={{ background: 'currentColor', opacity: 0.35, borderRadius: '2px', height: '50%' }} />
        </div>
        <span className="layout-label">3 on 1</span>
      </div>

      {/* 4-on-1 (2x2 Grid) */}
      <div
        className={`layout-option-card ${currentLayout === '4-on-1' ? 'selected' : ''}`}
        onClick={() => onSelectLayout('4-on-1')}
      >
        <div className="layout-icon-preview" style={{ gridTemplateColumns: '1fr 1fr', gridTemplateRows: '1fr 1fr' }}>
          <div style={{ background: 'currentColor', opacity: 0.35, borderRadius: '2px' }} />
          <div style={{ background: 'currentColor', opacity: 0.35, borderRadius: '2px' }} />
          <div style={{ background: 'currentColor', opacity: 0.35, borderRadius: '2px' }} />
          <div style={{ background: 'currentColor', opacity: 0.35, borderRadius: '2px' }} />
        </div>
        <span className="layout-label">4 on 1</span>
      </div>
    </div>
  );
};

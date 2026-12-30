import { Link2, ListTree, Network, ScanSearch, Sparkles, Tag } from 'lucide-react';

export type RightPanelKey = 'outline' | 'backlinks' | 'graph' | 'ask' | 'ai';

interface RightRailProps {
  activePanel: RightPanelKey | null;
  /** 点已激活的按钮 = 收起；点其它 = 切到那个面板（互斥在 App 侧统一做） */
  onTogglePanel: (p: RightPanelKey) => void;
  /** 元数据行（标签/别名）：头部那一行的收起/展开开关 */
  metaOpen: boolean;
  onToggleMeta: () => void;
}

const PANEL_ITEMS: Array<{ key: RightPanelKey; icon: typeof ListTree; label: string }> = [
  { key: 'outline', icon: ListTree, label: '大纲' },
  { key: 'backlinks', icon: Link2, label: '反向链接' },
  { key: 'graph', icon: Network, label: '知识图谱' },
  { key: 'ask', icon: ScanSearch, label: '问笔记' },
  { key: 'ai', icon: Sparkles, label: 'AI 助手' },
];

/** 右缘工具栏：面板与元数据行的一按钮开关（镜像左侧活动栏，激活指示条在右缘） */
export function RightRail({ activePanel, onTogglePanel, metaOpen, onToggleMeta }: RightRailProps) {
  return (
    <div className="right-rail" role="navigation" aria-label="右侧工具栏">
      <div className="activity-bar-group">
        {PANEL_ITEMS.map(({ key, icon: Icon, label }) => (
          <button
            key={key}
            className={`activity-bar-btn ${activePanel === key ? 'active' : ''}`}
            aria-pressed={activePanel === key}
            onClick={() => onTogglePanel(key)}
            title={label}
            aria-label={label}
          >
            <Icon size={18} />
          </button>
        ))}
      </div>
      <div className="activity-bar-group activity-bar-bottom">
        <button
          className={`activity-bar-btn ${metaOpen ? 'active' : ''}`}
          aria-pressed={metaOpen}
          onClick={onToggleMeta}
          title="标签 / 别名"
          aria-label="标签与别名"
        >
          <Tag size={18} />
        </button>
      </div>
    </div>
  );
}

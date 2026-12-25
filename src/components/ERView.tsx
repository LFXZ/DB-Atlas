import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  Handle,
  Position,
  MarkerType,
  getNodesBounds,
  getViewportForBounds,
  useNodesState,
  useEdgesState,
  useReactFlow,
  type Node,
  type Edge,
  type NodeProps
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import dagre from 'dagre';
import { toPng } from 'html-to-image';
import {
  Download,
  Eye,
  FileCode2,
  FileDown,
  GitFork,
  KeyRound,
  Layers,
  Link2,
  Loader2,
  Maximize2,
  RefreshCw,
  Route,
  Search,
  Sparkles,
  Table2,
  Wand2,
  X
} from 'lucide-react';
import type { ColumnInfo, SchemaSnapshot, TableInfo } from '../../shared/types';
import { useAppStore, type Tab } from '../store/useAppStore';
import { useLightTheme } from '../lib/useLightTheme';
import { formatNumber, tableHue } from '../lib/format';
import { unlockAchievement } from '../lib/achievements';

const NODE_WIDTH = 248;
const ROW_HEIGHT = 21;
const HEADER_HEIGHT = 40;

type TableNodeData = {
  table: TableInfo;
  columns: ColumnInfo[];
  fkColumns: string[];
  showColumns: boolean;
  color: string;
  /** 与当前选中表直接相关 */
  related?: boolean;
  /** 在选中高亮时被弱化 */
  dimmed?: boolean;
};

function modulePrefix(name: string): string {
  const index = name.indexOf('_');
  return index > 0 ? name.slice(0, index) : name;
}

function escapeXml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

type TableNode = Node<TableNodeData, 'table'>;

type TablePath = {
  from: string;
  to: string;
  tables: string[];
  edgeIds: string[];
};

function nodeHeight(node: TableNode): number {
  if (!node.data.showColumns) return HEADER_HEIGHT;
  return HEADER_HEIGHT + Math.min(node.data.columns.length, 14) * ROW_HEIGHT + 8;
}

function TableNodeView({ data, selected }: NodeProps<TableNode>) {
  const columns = data.showColumns ? data.columns.slice(0, 14) : [];
  return (
    <div
      className={`er-node${selected ? ' selected' : ''}${data.related ? ' er-related' : ''}${data.dimmed ? ' er-dimmed' : ''}`}
      style={{ '--node-accent': data.color } as CSSProperties}
    >
      <Handle type="target" position={Position.Left} className="er-handle" />
      <div className="er-node-head">
        <span className="er-node-icon">
          {data.table.kind === 'view' ? <Eye size={13} /> : <Table2 size={13} />}
        </span>
        <span className="er-node-name" title={data.table.displayName ? `${data.table.name} · ${data.table.displayName}` : data.table.name}>
          {data.table.name}
        </span>
        {data.table.rowCount !== undefined && (
          <span className="er-node-rows">{formatNumber(data.table.rowCount)}</span>
        )}
      </div>
      {data.showColumns && (
        <div className="er-cols">
          {columns.map((col) => (
            <div className="er-col" key={col.name}>
              <span className="er-col-name" title={col.name}>
                {col.primaryKey ? (
                  <KeyRound size={10} className="col-pk" />
                ) : data.fkColumns.includes(col.name) ? (
                  <Link2 size={10} className="fk-mark" />
                ) : (
                  <span className="er-col-dot" />
                )}
                {col.name}
              </span>
              <span className="er-col-type">{col.dataType.replace(/\(.*\)/, '')}</span>
            </div>
          ))}
          {data.columns.length > 14 && <div className="er-col-more">还有 {data.columns.length - 14} 个字段…</div>}
        </div>
      )}
      <Handle type="source" position={Position.Right} className="er-handle" />
    </div>
  );
}

const nodeTypes = { table: TableNodeView };

function ERCanvas({ tab }: { tab: Tab }) {
  const session = useAppStore((s) => s.session);
  const openTable = useAppStore((s) => s.openTable);
  const toggleAi = useAppStore((s) => s.toggleAi);
  const notify = useAppStore((s) => s.notify);
  const erPositions = useAppStore((s) => s.erPositions);
  const setErNodePosition = useAppStore((s) => s.setErNodePosition);
  const dictionary = useAppStore((s) => s.dictionary);
  const light = useLightTheme();
  const { fitView, zoomIn, zoomOut } = useReactFlow();

  const schema = tab.schema || '';
  const positionsKey = session ? `${session.connectionId}:${schema}` : '';

  const [snapshot, setSnapshot] = useState<SchemaSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showColumns, setShowColumns] = useState(true);
  const [moduleColor, setModuleColor] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [focus, setFocus] = useState<string | null>(tab.table || null);
  const [focusQuery, setFocusQuery] = useState('');
  const [focusHits, setFocusHits] = useState<TableInfo[]>([]);
  const [focusLoading, setFocusLoading] = useState(false);
  const [pathOpen, setPathOpen] = useState(false);
  const [pathFrom, setPathFrom] = useState(tab.table || '');
  const [pathTo, setPathTo] = useState('');
  const [pathFromQuery, setPathFromQuery] = useState('');
  const [pathToQuery, setPathToQuery] = useState('');
  const [pathFocus, setPathFocus] = useState<'from' | 'to' | null>(null);
  const [pathFromHits, setPathFromHits] = useState<TableInfo[]>([]);
  const [pathToHits, setPathToHits] = useState<TableInfo[]>([]);
  const [pathSearching, setPathSearching] = useState<'from' | 'to' | null>(null);
  const [path, setPath] = useState<TablePath | null>(null);
  const [nodes, setNodes, onNodesChange] = useNodesState<TableNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const positionsRef = useRef(erPositions);
  positionsRef.current = erPositions;

  useEffect(() => {
    setFocus(tab.table || null);
  }, [tab]);

  useEffect(() => {
    if (!session) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    window.dbx
      .schemaSnapshot(session.sessionId, schema, focus || undefined)
      .then((result) => {
        if (!cancelled) setSnapshot(result);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [session, schema, refreshToken, dictionary?.importedAt, focus]);

  // 大表库下不在渲染层遍历几十万张表，聚焦搜索交给主进程的缓存清单。
  useEffect(() => {
    const query = focusQuery.trim();
    if (!session || !query) {
      setFocusHits([]);
      setFocusLoading(false);
      return;
    }
    let cancelled = false;
    setFocusLoading(true);
    const timer = setTimeout(() => {
      window.dbx
        .searchTables(session.sessionId, schema, query, 8)
        .then((hits) => {
          if (!cancelled) setFocusHits(hits);
        })
        .catch(() => {
          if (!cancelled) setFocusHits([]);
        })
        .finally(() => {
          if (!cancelled) setFocusLoading(false);
        });
    }, 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [session, schema, focusQuery, dictionary?.importedAt]);

  // 路径选择器：按表名 / 中文名检索当前 Schema，用于选择起点与终点。
  useEffect(() => {
    const side = pathFocus;
    const query = side === 'from' ? pathFromQuery.trim() : side === 'to' ? pathToQuery.trim() : '';
    if (!session || !side || !query) {
      if (side === 'from') setPathFromHits([]);
      if (side === 'to') setPathToHits([]);
      setPathSearching(null);
      return;
    }
    let cancelled = false;
    setPathSearching(side);
    const timer = setTimeout(() => {
      window.dbx
        .searchTables(session.sessionId, schema, query, 8)
        .then((hits) => {
          if (cancelled) return;
          if (side === 'from') setPathFromHits(hits);
          else setPathToHits(hits);
        })
        .catch(() => {
          if (cancelled) return;
          if (side === 'from') setPathFromHits([]);
          else setPathToHits([]);
        })
        .finally(() => {
          if (!cancelled) setPathSearching(null);
        });
    }, 160);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [session, schema, pathFocus, pathFromQuery, pathToQuery, dictionary?.importedAt]);

  useEffect(() => {
    setPath(null);
  }, [snapshot]);

  const graph = useMemo(() => {
    if (!snapshot) return { nodes: [] as TableNode[], edges: [] as Edge[], fkCount: 0 };
    const names = new Set(snapshot.tables.map((entry) => entry.table.name));
    const fkColumns = new Map<string, string[]>();
    for (const entry of snapshot.tables) {
      for (const fk of entry.foreignKeys) {
        const list = fkColumns.get(fk.fromTable) || [];
        list.push(...fk.fromColumns);
        fkColumns.set(fk.fromTable, [...new Set(list)]);
      }
    }

    const dagreGraph = new dagre.graphlib.Graph();
    dagreGraph.setDefaultEdgeLabel(() => ({}));
    dagreGraph.setGraph({ rankdir: 'LR', nodesep: 46, ranksep: 120, marginx: 32, marginy: 32 });
    const heights = new Map<string, number>();
    for (const entry of snapshot.tables) {
      const height = showColumns
        ? HEADER_HEIGHT + Math.min(entry.columns.length, 14) * ROW_HEIGHT + 8
        : HEADER_HEIGHT;
      heights.set(entry.table.name, height);
      dagreGraph.setNode(entry.table.name, { width: NODE_WIDTH, height });
    }

    const edgeList: Edge[] = [];
    const seen = new Set<string>();
    let fkCount = 0;
    for (const entry of snapshot.tables) {
      for (const fk of entry.foreignKeys) {
        const id = `${fk.fromTable}::${fk.name}::${fk.toTable}`;
        if (seen.has(id) || !names.has(fk.toTable)) continue;
        seen.add(id);
        fkCount += 1;
        const inferred = fk.source === 'inferred' || fk.source === 'dictionary';
        const color = inferred ? 'rgba(240,180,92,0.62)' : 'rgba(140,155,190,0.45)';
        const marker = inferred ? 'rgba(240,180,92,0.8)' : 'rgba(150,165,200,0.7)';
        dagreGraph.setEdge(fk.fromTable, fk.toTable);
        edgeList.push({
          id,
          source: fk.fromTable,
          target: fk.toTable,
          type: 'smoothstep',
          style: {
            stroke: color,
            strokeWidth: inferred ? 1.3 : 1.4,
            strokeDasharray: inferred ? '5 4' : undefined
          },
          markerEnd: { type: MarkerType.ArrowClosed, width: 14, height: 14, color: marker },
          data: { name: fk.name, inferred, source: fk.source, reason: fk.reason }
        });
      }
    }

    dagre.layout(dagreGraph);
    const saved = positionsRef.current[positionsKey] || {};

    const nextNodes: TableNode[] = snapshot.tables.map((entry) => {
      const name = entry.table.name;
      const layoutNode = dagreGraph.node(name);
      const height = heights.get(name) || HEADER_HEIGHT;
      const position = saved[name] || {
        x: layoutNode ? layoutNode.x - NODE_WIDTH / 2 : 0,
        y: layoutNode ? layoutNode.y - height / 2 : 0
      };
      return {
        id: name,
        type: 'table',
        position,
        data: {
          table: entry.table,
          columns: entry.columns,
          fkColumns: fkColumns.get(name) || [],
          showColumns,
          color: moduleColor
            ? `hsl(${tableHue(modulePrefix(name))} 60% 60%)`
            : `hsl(${tableHue(name)} 62% 62%)`
        }
      };
    });

    return { nodes: nextNodes, edges: edgeList, fkCount };
  }, [snapshot, showColumns, moduleColor, positionsKey]);

  useEffect(() => {
    setNodes(graph.nodes);
    setEdges(graph.edges);
    if (graph.nodes.length) {
      const timer = setTimeout(() => {
        void fitView({ padding: 0.14, minZoom: 0.5, duration: 350 });
      }, 80);
      return () => clearTimeout(timer);
    }
  }, [graph, setNodes, setEdges, fitView]);

  const autoLayout = useCallback(() => {
    if (!snapshot) return;
    const dagreGraph = new dagre.graphlib.Graph();
    dagreGraph.setDefaultEdgeLabel(() => ({}));
    dagreGraph.setGraph({ rankdir: 'LR', nodesep: 46, ranksep: 120, marginx: 32, marginy: 32 });
    for (const entry of snapshot.tables) {
      const height = showColumns
        ? HEADER_HEIGHT + Math.min(entry.columns.length, 14) * ROW_HEIGHT + 8
        : HEADER_HEIGHT;
      dagreGraph.setNode(entry.table.name, { width: NODE_WIDTH, height });
    }
    const names = new Set(snapshot.tables.map((entry) => entry.table.name));
    for (const entry of snapshot.tables) {
      for (const fk of entry.foreignKeys) {
        if (names.has(fk.toTable)) dagreGraph.setEdge(fk.fromTable, fk.toTable);
      }
    }
    dagre.layout(dagreGraph);
    setNodes((current) =>
      current.map((node) => {
        const layoutNode = dagreGraph.node(node.id);
        if (!layoutNode) return node;
        const height = nodeHeight(node);
        const position = { x: layoutNode.x - NODE_WIDTH / 2, y: layoutNode.y - height / 2 };
        setErNodePosition(positionsKey, node.id, position);
        return { ...node, position };
      })
    );
    setTimeout(() => void fitView({ padding: 0.14, minZoom: 0.5, duration: 400 }), 60);
  }, [snapshot, showColumns, setNodes, setErNodePosition, positionsKey, fitView]);

  const selectedEntry = snapshot?.tables.find((entry) => entry.table.name === selectedId);

  const exportImage = useCallback(async () => {
    if (exporting || !nodes.length) {
      if (!nodes.length) notify('info', '当前没有可导出的节点');
      return;
    }
    const viewportEl = document.querySelector('.er-canvas .react-flow__viewport') as HTMLElement | null;
    if (!viewportEl) {
      notify('error', '未找到画布节点');
      return;
    }
    setExporting(true);
    const previousTransform = viewportEl.style.transform;
    const previousTransition = viewportEl.style.transition;
    try {
      const bounds = getNodesBounds(nodes);
      const padding = 56;
      const width = Math.max(640, Math.ceil(bounds.width + padding * 2));
      const height = Math.max(420, Math.ceil(bounds.height + padding * 2));
      const viewport = getViewportForBounds(bounds, width, height, 0.2, 1.6, '56px');
      viewportEl.style.transition = 'none';
      viewportEl.style.transformOrigin = 'top left';
      viewportEl.style.transform = `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})`;
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      );
      const dataUrl = await toPng(viewportEl, {
        backgroundColor: '#0a0d13',
        width,
        height,
        pixelRatio: 2
      });
      const link = document.createElement('a');
      link.download = `${schema || 'schema'}-er-diagram.png`;
      link.href = dataUrl;
      link.click();
      notify('success', 'ER 图已导出为 PNG');
    } catch (error) {
      notify('error', `导出失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      viewportEl.style.transform = previousTransform;
      viewportEl.style.transition = previousTransition;
      setExporting(false);
    }
  }, [exporting, nodes, notify, schema]);

  const exportDbml = useCallback(() => {
    if (!snapshot) {
      notify('info', '请等待 ER 图加载完成');
      return;
    }
    const lines: string[] = [`// ${schema} · 由 DB Atlas 导出`, ''];
    for (const entry of snapshot.tables) {
      lines.push(`Table "${entry.table.name}" {`);
      for (const column of entry.columns) {
        const type = (column.dataType || 'unknown').replace(/\s+/g, '_');
        const attrs: string[] = [];
        if (column.primaryKey) attrs.push('pk');
        if (!column.nullable) attrs.push('not null');
        if (column.comment) attrs.push(`note: '${column.comment.replace(/'/g, "\\'")}'`);
        lines.push(`  "${column.name}" ${type}${attrs.length ? ` [${attrs.join(', ')}]` : ''}`);
      }
      lines.push('}', '');
    }
    const seen = new Set<string>();
    for (const entry of snapshot.tables) {
      for (const fk of entry.foreignKeys) {
        if (!fk.fromColumns.length || !fk.toColumns.length) continue;
        if (!snapshot.tables.some((item) => item.table.name === fk.toTable)) continue;
        const key = `${fk.fromTable}.${fk.fromColumns[0]}->${fk.toTable}.${fk.toColumns[0]}`;
        if (seen.has(key)) continue;
        seen.add(key);
        lines.push(
          `Ref: "${fk.fromTable}"."${fk.fromColumns[0]}" > "${fk.toTable}"."${fk.toColumns[0]}"`
        );
      }
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${schema || 'schema'}-er.dbml`;
    anchor.click();
    URL.revokeObjectURL(url);
    notify('success', 'ER 图已导出为 DBML');
  }, [snapshot, schema, notify]);

  const handleSelect = useCallback(
    (tableId: string | null) => {
      setSelectedId(tableId);
      setEdges((current) =>
        current.map((edge) => {
          const connected = tableId ? edge.source === tableId || edge.target === tableId : false;
          const inferred = Boolean((edge.data as { inferred?: boolean } | undefined)?.inferred);
          const baseStroke = inferred ? 'rgba(240,180,92,0.62)' : 'rgba(140,155,190,0.45)';
          const baseMarker = inferred ? 'rgba(240,180,92,0.8)' : 'rgba(150,165,200,0.7)';
          return {
            ...edge,
            animated: connected,
            style: {
              stroke: connected ? 'var(--accent)' : baseStroke,
              strokeWidth: connected ? 2.1 : inferred ? 1.3 : 1.4,
              strokeDasharray: inferred && !connected ? '5 4' : undefined
            },
            markerEnd: {
              type: MarkerType.ArrowClosed,
              width: 14,
              height: 14,
              color: connected ? 'var(--accent)' : baseMarker
            }
          };
        })
      );
    },
    [setEdges]
  );

  const findPath = useCallback(
    (from: string, to: string) => {
      if (!snapshot) {
        notify('info', '请等待 ER 图加载完成');
        return;
      }
      const start = from.trim();
      const end = to.trim();
      if (!start || !end) {
        notify('info', '请先选择起点和终点表');
        return;
      }
      if (start === end) {
        setPath({ from: start, to: end, tables: [start], edgeIds: [] });
        setPathOpen(false);
        notify('info', '起点与终点相同');
        return;
      }
      const names = new Set(snapshot.tables.map((entry) => entry.table.name));
      if (!names.has(start) || !names.has(end)) {
        notify('info', '起点或终点不在当前展示范围内，可先通过「聚焦」加载相关表');
        return;
      }
      const adjacency = new Map<string, { to: string; edgeId: string }[]>();
      const seenEdges = new Set<string>();
      for (const entry of snapshot.tables) {
        for (const fk of entry.foreignKeys) {
          if (!names.has(fk.toTable)) continue;
          const edgeId = `${fk.fromTable}::${fk.name}::${fk.toTable}`;
          if (seenEdges.has(edgeId)) continue;
          seenEdges.add(edgeId);
          const forward = adjacency.get(fk.fromTable) || [];
          forward.push({ to: fk.toTable, edgeId });
          adjacency.set(fk.fromTable, forward);
          const backward = adjacency.get(fk.toTable) || [];
          backward.push({ to: fk.fromTable, edgeId });
          adjacency.set(fk.toTable, backward);
        }
      }
      const previous = new Map<string, { from: string; edgeId: string }>();
      const visited = new Set<string>([start]);
      let frontier = [start];
      let found = false;
      for (let depth = 0; depth < 8 && frontier.length && !found; depth += 1) {
        const next: string[] = [];
        for (const node of frontier) {
          for (const link of adjacency.get(node) || []) {
            if (visited.has(link.to)) continue;
            visited.add(link.to);
            previous.set(link.to, { from: node, edgeId: link.edgeId });
            if (link.to === end) {
              found = true;
              break;
            }
            next.push(link.to);
          }
          if (found) break;
        }
        frontier = next;
      }
      if (!found) {
        notify('info', '当前展示范围内最多 8 跳未找到关联路径');
        return;
      }
      const tables: string[] = [end];
      const edgeIds: string[] = [];
      let cursor = end;
      while (cursor !== start) {
        const step = previous.get(cursor);
        if (!step) break;
        edgeIds.unshift(step.edgeId);
        tables.unshift(step.from);
        cursor = step.from;
      }
      setPath({ from: start, to: end, tables, edgeIds });
      setPathOpen(false);
    },
    [snapshot, notify]
  );

  const displayEdges = useMemo(() => {
    if (!path) return edges;
    const onPath = new Set(path.edgeIds);
    return edges.map((edge) => {
      if (onPath.has(edge.id)) {
        return {
          ...edge,
          animated: true,
          style: {
            ...edge.style,
            stroke: 'var(--accent)',
            strokeWidth: 2.8,
            strokeDasharray: undefined,
            opacity: 1
          },
          markerEnd: {
            type: MarkerType.ArrowClosed,
            width: 16,
            height: 16,
            color: 'var(--accent)'
          }
        };
      }
      return {
        ...edge,
        animated: false,
        style: { ...edge.style, opacity: 0.14 }
      };
    });
  }, [edges, path]);

  const relatedIds = useMemo(() => {
    if (!selectedId || !snapshot) return null;
    const ids = new Set<string>([selectedId]);
    for (const entry of snapshot.tables) {
      for (const fk of entry.foreignKeys) {
        if (fk.fromTable === selectedId) ids.add(fk.toTable);
        if (fk.toTable === selectedId) ids.add(fk.fromTable);
      }
    }
    return ids;
  }, [selectedId, snapshot]);

  const displayNodes = useMemo(
    () =>
      nodes.map((node) => ({
        ...node,
        data: {
          ...node.data,
          related: relatedIds ? relatedIds.has(node.id) : false,
          dimmed: relatedIds ? !relatedIds.has(node.id) : false
        }
      })),
    [nodes, relatedIds]
  );

  const modules = useMemo(() => {
    const map = new Map<string, number>();
    for (const entry of snapshot?.tables || []) {
      const prefix = modulePrefix(entry.table.name);
      map.set(prefix, (map.get(prefix) || 0) + 1);
    }
    return [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);
  }, [snapshot]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"], .cm-editor')) return;
      if (event.key === '+' || event.key === '=') {
        event.preventDefault();
        void zoomIn({ duration: 160 });
      } else if (event.key === '-') {
        event.preventDefault();
        void zoomOut({ duration: 160 });
      } else if (event.key === '0') {
        event.preventDefault();
        void fitView({ padding: 0.14, minZoom: 0.5, duration: 300 });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [zoomIn, zoomOut, fitView]);

  const exportSvg = useCallback(() => {
    if (!snapshot || !nodes.length) {
      notify('info', '当前没有可导出的节点');
      return;
    }
    const bounds = getNodesBounds(nodes);
    const padding = 48;
    const width = Math.max(640, Math.ceil(bounds.width + padding * 2));
    const height = Math.max(420, Math.ceil(bounds.height + padding * 2));
    const dx = padding - bounds.x;
    const dy = padding - bounds.y;
    const byId = new Map(nodes.map((node) => [node.id, node]));
    const parts: string[] = [
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
      '<defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#7d8db0"/></marker></defs>',
      `<rect width="100%" height="100%" fill="#0a0d13"/>`
    ];
    for (const edge of edges) {
      const source = byId.get(edge.source);
      const target = byId.get(edge.target);
      if (!source || !target) continue;
      const sx = source.position.x + dx + NODE_WIDTH;
      const sy = source.position.y + dy + nodeHeight(source) / 2;
      const tx = target.position.x + dx;
      const ty = target.position.y + dy + nodeHeight(target) / 2;
      parts.push(
        `<line x1="${sx}" y1="${sy}" x2="${tx}" y2="${ty}" stroke="#5b6a8c" stroke-width="1.3" marker-end="url(#arrow)"/>`
      );
    }
    for (const node of nodes) {
      const x = node.position.x + dx;
      const y = node.position.y + dy;
      const h = nodeHeight(node);
      const color = node.data.color;
      parts.push(
        `<g><rect x="${x}" y="${y}" width="${NODE_WIDTH}" height="${h}" rx="10" fill="#12161f" stroke="${color}" stroke-width="1.2"/>`,
        `<text x="${x + 12}" y="${y + 25}" fill="${color}" font-size="13" font-family="Consolas, monospace">${escapeXml(node.data.table.name)}</text>`
      );
      if (node.data.showColumns) {
        node.data.columns.slice(0, 14).forEach((column, index) => {
          parts.push(
            `<text x="${x + 14}" y="${y + HEADER_HEIGHT + 14 + index * ROW_HEIGHT}" fill="#98a2b6" font-size="10" font-family="Consolas, monospace">${escapeXml(column.name)}</text>`
          );
        });
      }
      parts.push('</g>');
    }
    parts.push('</svg>');
    const blob = new Blob([parts.join('\n')], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${schema || 'schema'}-er.svg`;
    anchor.click();
    URL.revokeObjectURL(url);
    notify('success', 'ER 图已导出为 SVG');
    const achievement = unlockAchievement('er-export');
    if (achievement) notify('success', `成就解锁：${achievement.title}`);
  }, [snapshot, nodes, edges, schema, notify]);

  const totalColumns = snapshot?.tables.reduce((sum, entry) => sum + entry.columns.length, 0) || 0;
  const inferredCount =
    snapshot?.tables.reduce(
      (sum, entry) => sum + entry.foreignKeys.filter((fk) => fk.source && fk.source !== 'db').length,
      0
    ) || 0;

  return (
    <div className="view er-view" data-testid="er-view">
      <header className="view-header">
        <div className="view-title">
          <span className="view-avatar er-avatar">
            <GitFork size={18} />
          </span>
          <div className="view-heading">
            <h2>ER 关系图</h2>
            <div className="view-meta">
              <span className="meta-chip">{schema}</span>
              <span className="meta-chip">
                {snapshot?.tables.length || 0} 张表
                {snapshot?.truncated ? ` / 共 ${(snapshot.totalTables || 0).toLocaleString('zh-CN')}` : ''}
              </span>
              {snapshot?.truncated && <span className="meta-chip">仅展示前 80 张</span>}
              <span className="meta-chip">{graph.fkCount} 条关系</span>
              {inferredCount > 0 && (
                <span className="meta-chip dict-chip">{inferredCount} 条字典/推断</span>
              )}
              <span className="meta-chip">{totalColumns} 个字段</span>
            </div>
          </div>
        </div>
        <div className="view-actions">
          <button
            className={`btn ghost small${showColumns ? ' active' : ''}`}
            onClick={() => setShowColumns((v) => !v)}
            title="显示或隐藏字段列表"
          >
            <Eye size={13} /> {showColumns ? '隐藏字段' : '显示字段'}
          </button>
          <button
            className={`btn ghost small${moduleColor ? ' active' : ''}`}
            onClick={() => setModuleColor((value) => !value)}
            title="按表名前缀为模块着色"
          >
            <Layers size={13} /> 模块着色
          </button>
          <button className="btn ghost small" onClick={autoLayout} title="重新自动布局">
            <Wand2 size={13} /> 自动布局
          </button>
          <button className="btn ghost small" onClick={() => void fitView({ padding: 0.14, minZoom: 0.5, duration: 300 })}>
            <Maximize2 size={13} /> 适应画布
          </button>
          <button
            className={`btn ghost small${pathOpen || path ? ' active' : ''}`}
            data-testid="er-path"
            onClick={() => {
              setPathOpen((value) => !value);
              if (!pathFrom) setPathFrom(tab.table || focus || '');
            }}
            title="查找两张表之间的最短关系路径"
          >
            <Route size={13} /> 路径
          </button>
          <button
            className="btn ghost small"
            data-testid="er-export"
            onClick={() => void exportImage()}
            disabled={exporting || !nodes.length}
            title="导出完整 ER 图为 PNG 图片"
          >
            {exporting ? <Loader2 size={13} className="spin" /> : <Download size={13} />}
            {exporting ? '导出中' : '导出图片'}
          </button>
          <button
            className="btn ghost small"
            data-testid="er-export-svg"
            onClick={exportSvg}
            disabled={!nodes.length}
            title="导出矢量 ER 图为 SVG"
          >
            <FileDown size={13} /> SVG
          </button>
          <button
            className="btn ghost small"
            data-testid="er-export-dbml"
            onClick={exportDbml}
            disabled={!nodes.length}
            title="导出 DBML，可用于 dbdiagram.io 等工具"
          >
            <FileCode2 size={13} /> DBML
          </button>
          <button className="btn ghost small" onClick={() => setRefreshToken((v) => v + 1)}>
            <RefreshCw size={13} /> 刷新
          </button>
        </div>
      </header>

      <div className="er-canvas">
        {error && <div className="inline-error">{error}</div>}

        <div className="er-focus">
          <div className="er-focus-box">
            <Search size={13} />
            <input
              data-testid="er-focus-search"
              placeholder="聚焦表名 / 中文名…"
              value={focusQuery}
              onChange={(event) => setFocusQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && focusHits[0]) {
                  setFocus(focusHits[0].name);
                  setFocusQuery('');
                } else if (event.key === 'Escape') {
                  setFocusQuery('');
                }
              }}
              spellCheck={false}
            />
            {focus && (
              <button
                className="er-focus-clear"
                data-testid="er-focus-clear"
                onClick={() => setFocus(null)}
                title="清除聚焦，恢复默认排序"
              >
                <X size={12} />
              </button>
            )}
          </div>
          {focus && (
            <div className="er-focus-chip">
              聚焦 <b>{focus}</b>
            </div>
          )}
          {focusQuery.trim() !== '' && (
            <div className="er-focus-menu">
              {focusLoading && focusHits.length === 0 && (
                <div className="er-focus-empty">搜索中…</div>
              )}
              {!focusLoading && focusHits.length === 0 && (
                <div className="er-focus-empty">没有匹配的表</div>
              )}
              {focusHits.map((entry) => (
                <button
                  key={entry.name}
                  className="er-focus-item"
                  onClick={() => {
                    setFocus(entry.name);
                    setFocusQuery('');
                  }}
                >
                  <Table2 size={12} />
                  <span className="mono">{entry.name}</span>
                  {entry.displayName && <span className="er-focus-display">{entry.displayName}</span>}
                </button>
              ))}
            </div>
          )}

          {pathOpen && (
            <div className="er-path-panel" data-testid="er-path-panel">
              <div className="er-path-row">
                <span className="er-path-label">起点</span>
                <div className="er-path-input">
                  <input
                    value={pathFromQuery || pathFrom}
                    placeholder="表名 / 中文名…"
                    onFocus={(event) => {
                      setPathFocus('from');
                      event.currentTarget.select();
                    }}
                    onChange={(event) => {
                      setPathFromQuery(event.target.value);
                      setPathFrom('');
                      setPathFocus('from');
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && pathFromHits[0]) {
                        setPathFrom(pathFromHits[0].name);
                        setPathFromQuery('');
                        setPathFocus(null);
                      } else if (event.key === 'Escape') {
                        setPathFocus(null);
                      }
                    }}
                    spellCheck={false}
                  />
                </div>
              </div>
              {pathFocus === 'from' && pathFromQuery.trim() !== '' && (
                <div className="er-path-menu">
                  {pathSearching === 'from' && pathFromHits.length === 0 && (
                    <div className="er-focus-empty">搜索中…</div>
                  )}
                  {pathSearching !== 'from' && pathFromHits.length === 0 && (
                    <div className="er-focus-empty">没有匹配的表</div>
                  )}
                  {pathFromHits.map((entry) => (
                    <button
                      key={entry.name}
                      className="er-focus-item"
                      onClick={() => {
                        setPathFrom(entry.name);
                        setPathFromQuery('');
                        setPathFocus(null);
                      }}
                    >
                      <Table2 size={12} />
                      <span className="mono">{entry.name}</span>
                      {entry.displayName && <span className="er-focus-display">{entry.displayName}</span>}
                    </button>
                  ))}
                </div>
              )}

              <div className="er-path-row">
                <span className="er-path-label">终点</span>
                <div className="er-path-input">
                  <input
                    value={pathToQuery || pathTo}
                    placeholder="表名 / 中文名…"
                    onFocus={(event) => {
                      setPathFocus('to');
                      event.currentTarget.select();
                    }}
                    onChange={(event) => {
                      setPathToQuery(event.target.value);
                      setPathTo('');
                      setPathFocus('to');
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && pathToHits[0]) {
                        setPathTo(pathToHits[0].name);
                        setPathToQuery('');
                        setPathFocus(null);
                      } else if (event.key === 'Escape') {
                        setPathFocus(null);
                      }
                    }}
                    spellCheck={false}
                  />
                </div>
              </div>
              {pathFocus === 'to' && pathToQuery.trim() !== '' && (
                <div className="er-path-menu">
                  {pathSearching === 'to' && pathToHits.length === 0 && (
                    <div className="er-focus-empty">搜索中…</div>
                  )}
                  {pathSearching !== 'to' && pathToHits.length === 0 && (
                    <div className="er-focus-empty">没有匹配的表</div>
                  )}
                  {pathToHits.map((entry) => (
                    <button
                      key={entry.name}
                      className="er-focus-item"
                      onClick={() => {
                        setPathTo(entry.name);
                        setPathToQuery('');
                        setPathFocus(null);
                      }}
                    >
                      <Table2 size={12} />
                      <span className="mono">{entry.name}</span>
                      {entry.displayName && <span className="er-focus-display">{entry.displayName}</span>}
                    </button>
                  ))}
                </div>
              )}

              <div className="er-path-actions">
                <button className="btn small primary" onClick={() => findPath(pathFrom, pathTo)}>
                  查找路径
                </button>
                <button
                  className="btn small"
                  onClick={() => {
                    setPathOpen(false);
                    setPath(null);
                    setPathFocus(null);
                  }}
                >
                  关闭
                </button>
              </div>
            </div>
          )}

          {path && (
            <div className="er-path-chip" data-testid="er-path-chip">
              <Route size={11} />
              <span title={path.tables.join(' → ')}>{path.tables.join(' → ')}</span>
              <button className="er-focus-clear" title="清除路径高亮" onClick={() => setPath(null)}>
                <X size={11} />
              </button>
            </div>
          )}
        </div>

        {moduleColor && modules.length > 0 && (
          <div className="er-module-legend">
            {modules.map(([name, count]) => (
              <span className="er-module-item" key={name}>
                <span
                  className="er-module-dot"
                  style={{ background: `hsl(${tableHue(name)} 60% 60%)` }}
                />
                {name} <em>{count}</em>
              </span>
            ))}
          </div>
        )}

        <ReactFlow
          nodes={displayNodes}
          edges={displayEdges}
          nodeTypes={nodeTypes}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onNodeClick={(_event, node) => handleSelect(node.id)}
          onNodeDoubleClick={(_event, node) => openTable(schema, node.id)}
          onPaneClick={() => handleSelect(null)}
          onNodeDragStop={(_event, node) => setErNodePosition(positionsKey, node.id, node.position)}
          fitView
          minZoom={0.15}
          maxZoom={1.8}
          nodesConnectable={false}
          elementsSelectable
          colorMode={light ? 'light' : 'dark'}
          proOptions={{ hideAttribution: false }}
        >
          <Background
            variant={BackgroundVariant.Dots}
            gap={22}
            size={1.2}
            color={light ? '#c3cbdb' : '#232a3a'}
          />
          <Controls showInteractive={false} position="bottom-left" />
          <MiniMap
            position="bottom-right"
            pannable
            zoomable
            nodeColor={(node) => (node.data as TableNodeData).color || '#444'}
            maskColor={light ? 'rgba(244,246,251,0.7)' : 'rgba(8,10,15,0.72)'}
          />
        </ReactFlow>

        {loading && (
          <div className="er-loading">
            <Loader2 size={18} className="spin" /> 正在分析表结构与外键…
          </div>
        )}
        {!loading && snapshot && snapshot.tables.length === 0 && (
          <div className="er-empty">当前模式没有可展示的表</div>
        )}

        {selectedEntry && (
          <div className="er-detail">
            <div className="er-detail-head">
              <span className="er-detail-icon" style={{ color: `hsl(${tableHue(selectedEntry.table.name)} 70% 70%)` }}>
                {selectedEntry.table.kind === 'view' ? <Eye size={15} /> : <Table2 size={15} />}
              </span>
              <div>
                <div className="er-detail-name">{selectedEntry.table.name}</div>
                <div className="er-detail-meta">
                  {selectedEntry.table.displayName ? `${selectedEntry.table.displayName} · ` : ''}
                  {selectedEntry.columns.length} 字段 ·{' '}
                  {selectedEntry.table.rowCount !== undefined
                    ? `${formatNumber(selectedEntry.table.rowCount)} 行`
                    : selectedEntry.table.kind === 'view'
                      ? '视图'
                      : '数据表'}
                </div>
              </div>
              <button className="icon-btn tiny" onClick={() => handleSelect(null)}>
                <X size={13} />
              </button>
            </div>
            <div className="er-detail-cols">
              {selectedEntry.columns.slice(0, 8).map((col) => (
                <div className="er-detail-col" key={col.name}>
                  <span className="er-col-name">
                    {col.primaryKey ? <KeyRound size={10} className="col-pk" /> : <span className="er-col-dot" />}
                    {col.name}
                  </span>
                  <span className="er-col-type">{col.dataType}</span>
                </div>
              ))}
            </div>
            <div className="er-detail-actions">
              <button className="btn small primary" onClick={() => openTable(schema, selectedEntry.table.name)}>
                打开数据
              </button>
              <button
                className="btn small"
                onClick={() => openTable(schema, selectedEntry.table.name, 'structure')}
              >
                查看结构
              </button>
              <button
                className="btn small"
                onClick={() => setFocus(selectedEntry.table.name)}
                title="以该表为中心展示其关联表"
              >
                聚焦此表
              </button>
              <button className="btn small" onClick={() => toggleAi(true)}>
                <Sparkles size={12} /> 问 AI
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="er-legend">
        <span>
          <KeyRound size={11} className="col-pk" /> 主键
        </span>
        <span>
          <Link2 size={11} className="fk-mark" /> 外键
        </span>
        {inferredCount > 0 && (
          <span>
            <span className="er-dash-legend" /> 字典/推断关系
          </span>
        )}
        <span className="er-tip">拖拽调整布局 · 双击打开表 · 输表名可聚焦其关联</span>
      </div>
    </div>
  );
}

export default function ERView({ tab }: { tab: Tab }) {
  return (
    <ReactFlowProvider>
      <ERCanvas tab={tab} />
    </ReactFlowProvider>
  );
}

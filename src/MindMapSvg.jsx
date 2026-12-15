import { connectorGeometry, portPoint, SIDES } from './mapConnectors.js';
import { useId } from 'react';
import { nodeFontSize, nodeSize, nodeTextLines, wrapMapText } from './mindMapModel';

export const mapColor = (value, fallback) => /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
export function MapNodeShape({ node }) {
  const { width, height } = nodeSize(node);
  const attrs = { fill: mapColor(node.fill, '#ffffff'), stroke: mapColor(node.color, '#83aaa9'), strokeWidth: 2 };
  if (node.shape === 'circle') return <circle cx={width / 2} cy={height / 2} r={width / 2 - 1} {...attrs}/>;
  if (node.shape === 'ellipse') return <ellipse cx={width / 2} cy={height / 2} rx={width / 2 - 1} ry={height / 2 - 1} {...attrs}/>;
  if (node.shape === 'diamond') return <polygon points={`${width / 2},1 ${width - 1},${height / 2} ${width / 2},${height - 1} 1,${height / 2}`} {...attrs}/>;
  return <rect width={width} height={height} rx={6} {...attrs}/>;
}

export function MapElements({ nodes, edges, selected = [], selectedEdge, search = '', onNodeDown, onNodeDoubleClick, onNodeKey, onEdge, onFold, onHandle, preview, showPorts, zoom = 1, interactive = false }) {
  const marker = 'map-arrow-' + useId().replace(/:/g, '');
  const boxes = nodes.map(node => ({ ...node, ...nodeSize(node) }));
  const lookup = new Map(boxes.map(node => [node.id, node]));
  const active = interactive && edges.find(edge => edge.id === selectedEdge);
  const geometry = active && connectorGeometry(lookup.get(active.from), lookup.get(active.to), active, boxes);
  const radius = 6 / Math.max(zoom, .45);
  function handle(position, label, action) {
    return <g className={'map-handle map-' + action.type} key={label} aria-label={label}
      transform={'translate(' + position.x + ' ' + position.y + ')'} onPointerDown={event => onHandle(event, action)}>
      <title>{label}</title>
      <circle r={radius * 1.9} fill="transparent"/>
      <circle r={radius} strokeWidth={radius / 3} stroke="#117d78" fill={action.type === 'bend' ? '#ffca6b' : '#fff'}/>
    </g>;
  }
  return <>
    <defs><marker id={marker} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="context-stroke"/></marker></defs>
    {edges.map(edge => {
      const from = lookup.get(edge.from), to = lookup.get(edge.to);
      if (!from || !to) return null;
      const { path, label } = connectorGeometry(from, to, edge, boxes);
      const lines = wrapMapText(edge.text || '', 200, 13), h = lines.length * 17 + 10;
      return <g key={edge.id} className={`mindmap-edge ${selectedEdge === edge.id ? 'selected' : ''}`} {...(interactive ? { role: 'button', tabIndex: 0, 'aria-label': `连接线：${from.text} 到 ${to.text}${edge.text ? `，${edge.text}` : ''}`, onClick: event => { event.stopPropagation(); onEdge?.(edge.id); }, onKeyDown: event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onEdge?.(edge.id); } } } : {})}>
        <path d={path} stroke={mapColor(edge.color, '#618e90')} strokeWidth={edge.width || 2} strokeDasharray={edge.dashed ? '8 5' : undefined} markerEnd={edge.arrow ? `url(#${marker})` : undefined} fill="none"/>
        {interactive && <path d={path} stroke="transparent" strokeWidth={16 / Math.max(zoom, .45)} fill="none"/>}
        {edge.text && <g transform={`translate(${label.x} ${label.y - (active === edge ? 22 / zoom : 0)})`}><rect x="-108" y={-h / 2} width="216" height={h} rx="4" fill="white" stroke="#d0e1df"/><text textAnchor="middle" fill="#36595d" fontSize="13" fontFamily="Segoe UI,Microsoft YaHei,sans-serif">{lines.map((line, i) => <tspan key={i} x="0" y={(i - (lines.length - 1) / 2) * 17 + 4}>{line}</tspan>)}</text></g>}
      </g>;
    })}
    {nodes.map(node => {
      const { width, height } = nodeSize(node), lines = nodeTextLines(node), font = nodeFontSize(node);
      const highlighted = selected.includes(node.id), matched = search && node.text?.toLocaleLowerCase().includes(search.toLocaleLowerCase());
      const hasEdges = edges.some(edge => edge.from === node.id);
      return <g key={node.id} transform={`translate(${node.x} ${node.y})`} className="mindmap-node" {...(interactive ? { role: 'button', tabIndex: 0, 'aria-label': `节点：${node.text || '未命名'}`, 'aria-pressed': highlighted, onPointerDown: event => onNodeDown?.(event, node), onDoubleClick: () => onNodeDoubleClick?.(node), onKeyDown: event => onNodeKey?.(event, node) } : {})}>
        {(highlighted || matched) && <rect x="-5" y="-5" width={width + 10} height={height + 10} rx="8" fill="none" stroke={highlighted ? '#176d72' : '#e6a334'} strokeWidth="3" strokeDasharray={matched && !highlighted ? '6 3' : undefined}/>}
        <MapNodeShape node={node}/>
        <text textAnchor="middle" fill={mapColor(node.textColor, '#254c50')} fontSize={font} fontWeight={node.bold ? 700 : 400} fontFamily="Segoe UI,Microsoft YaHei,sans-serif" pointerEvents="none">{lines.map((line, index) => <tspan key={index} x={width / 2} y={height / 2 + (index - (lines.length - 1) / 2) * font * 1.35 + font * .34}>{line}</tspan>)}</text>
        {interactive && (hasEdges || node.collapsed) && <g role="button" tabIndex={0} aria-label={`${node.collapsed ? '展开' : '折叠'}分支：${node.text}`} onPointerDown={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); onFold?.(node); }} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.stopPropagation(); event.preventDefault(); onFold?.(node); } }}><circle cx={width + 14} cy={8} r="11" fill="#fff" stroke="#79aaa8"/><text x={width + 14} y={13} textAnchor="middle" fontSize="17" fill="#23686b">{node.collapsed ? '+' : '−'}</text></g>}
      </g>;
    })}
    {interactive && showPorts && boxes.filter(box => selected.includes(box.id) || preview?.target === box.id).map(box =>
      <g key={box.id} className="map-ports">
        {SIDES.map(side => handle(portPoint(box, side), '从' + (box.text || '未命名') + { top: '上', bottom: '下', left: '左', right: '右' }[side] + '侧连线',
          { type: 'port', node: box.id, side }))}
      </g>)}
    {geometry && showPorts && <>
      {handle(geometry.start, '拖动更换起点', { type: 'endpoint', end: 'from', edge: active })}
      {handle(geometry.end, '拖动更换终点', { type: 'endpoint', end: 'to', edge: active })}
      {geometry.handle && handle(geometry.handle, '拖动调整路径', { type: 'bend', edge: active, center: geometry.center })}
    </>}
    {preview && <g pointerEvents="none">
      <path d={preview.path} fill="none" stroke="#16827e" strokeWidth={2 / zoom} strokeDasharray="6 4"/>
      <circle cx={preview.point.x} cy={preview.point.y} r={radius} fill={preview.target ? '#16827e' : 'white'} stroke="#16827e" strokeWidth={2 / zoom}/>
    </g>}
  </>;
}

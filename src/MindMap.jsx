import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link2, Maximize2, Minimize2, Trash2, X, Plus, Minus, Undo2, Redo2, Copy, Hand, Scan, Download, Upload, Search, Type } from 'lucide-react';
import { autoLayout, connectNodes, fitMapView, hasMapOverlaps, MAP_FONT_SIZE, mapBounds, moveMapItems, MAX_MAP_SIZE, MAX_TEXT_BOXES, newMapTextBox, newNode, nodeSize, normalizeMap, resizeMapTextBox, SHAPES, styleMindMap, TEXT_BOX_HEIGHT, TEXT_BOX_WIDTH, textBoxAngle, textBoxBounds, textBoxMetrics, visibleMap } from './mindMapModel';
import { connectorGeometry, portPoint, SIDES } from './mapConnectors';
import { MapElements } from './MindMapSvg';
import './mindMap.css';

const initial = [{ id: 'root', text: '中心主题', x: 80, y: 110, shape: 'rectangle' }];
const shapeNames = { rectangle: '长方形', square: '正方形', circle: '圆形', ellipse: '椭圆形', diamond: '菱形' };
const sideNames = { auto: '自动', top: '上', right: '右', bottom: '下', left: '左' };
const styles = { curve: '曲线', straight: '直线', elbow: '折线' };
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const id = () => crypto.randomUUID();
const dragShape = 'application/x-yingxing-map-shape';

function MapNumberField({ label, name, value, range, onChange }) {
  const [min, max] = range;
  return <label>{label}<input key={value} type="number" aria-label={name} min={min} max={max} defaultValue={value}
    onBlur={event => {
      const entered = event.currentTarget.valueAsNumber;
      const next = Number.isFinite(entered) ? clamp(Math.round(entered), min, max) : value;
      event.currentTarget.value = next === value ? value : onChange(next) ?? next;
    }}
    onKeyDown={event => {
      if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); }
      if (event.key === 'Escape') { event.stopPropagation(); event.currentTarget.value = value; event.currentTarget.blur(); }
    }}/></label>;
}

export default function MindMap({ value, onChange }) {
  const map = useMemo(() => { const next = normalizeMap(value); if (!next.nodes.length) next.nodes = initial; return next; }, [value]);
  const [draft, setDraft] = useState(null);
  const [preview, setPreview] = useState(null);
  const [edit, setEdit] = useState(null);
  const display = draft || map;
  const visible = useMemo(() => visibleMap(display), [display]);
  const [selection, setSelection] = useState([map.nodes[0].id]);
  const [selectedEdge, setSelectedEdge] = useState(null);
  const [connectFrom, setConnectFrom] = useState(null);
  const [connecting, setConnecting] = useState(false);
  const [full, setFull] = useState(false);
  const [focus, setFocus] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [viewSize, setViewSize] = useState({ width: 0, height: 0 });
  const [hand, setHand] = useState(false);
  const [selectArea, setSelectArea] = useState(false);
  const [area, setArea] = useState(null);
  const [query, setQuery] = useState('');
  const [message, setMessage] = useState('');
  const [layout, setLayout] = useState('balanced');
  const [format, setFormat] = useState('svg');
  const [exporting, setExporting] = useState(false);
  const [, refresh] = useState(0);
  const viewport = useRef(null), svg = useRef(null), fileInput = useRef(null);
  const editingId = useRef(null);
  const current = useRef(null), drag = useRef(null), pointerTouches = useRef(new Map()), pinch = useRef(null);
  const history = useRef({ past: [], future: [] });
  const pendingView = useRef(null);
  const pendingScroll = useRef(null);
  function shiftViewport(shift) {
    const view = viewport.current;
    pendingScroll.current = { left: view.scrollLeft + shift.x * zoom, top: view.scrollTop + shift.y * zoom };
  }
  useLayoutEffect(() => {
    const view = viewport.current, target = pendingScroll.current;
    if (view && target) {
      view.scrollLeft = target.left;
      view.scrollTop = target.top;
      pendingScroll.current = null;
    }
    const state = drag.current;
    if (state?.type === 'nodes') {
      // Switching between node and edge properties can resize the viewport mid-drag.
      const rect = svg.current.getBoundingClientRect();
      const offsetX = (state.shift?.x || 0) * zoom + state.scrollX;
      const offsetY = (state.shift?.y || 0) * zoom + state.scrollY;
      view.scrollLeft += rect.left - state.origin.left + offsetX;
      view.scrollTop += rect.top - state.origin.top + offsetY;
      state.left = view.scrollLeft - offsetX;
      state.top = view.scrollTop - offsetY;
    }
  });
  current.current = { map, onChange, zoom };
  const chosen = map.nodes.find(node => node.id === selection[0]);
  const chosenBox = map.textBoxes.find(box => box.id === selection[0]);
  const chosenBoxSize = chosenBox && textBoxMetrics(chosenBox);
  const chosenEdge = map.edges.find(edge => edge.id === selectedEdge);
  const overlaps = useMemo(() => hasMapOverlaps(map.nodes), [map.nodes]);

  function remember(before, shift) { history.current.past.push({ map: structuredClone(before), shift }); if (history.current.past.length > 50) history.current.past.shift(); history.current.future = []; refresh(n => n + 1); }
  function save(next, record = true, shift) {
    const before = current.current.map, normalized = normalizeMap(next);
    if (JSON.stringify(before) === JSON.stringify(normalized)) return;
    if (record) remember(before, shift);
    current.current = { ...current.current, map: normalized };
    current.current.onChange(normalized);
  }
  function restore(source, destination, direction) {
    const entry = source.pop();
    if (!entry) return;
    destination.push({ map: current.current.map, shift: entry.shift });
    if (entry.shift) shiftViewport({ x: direction * entry.shift.x, y: direction * entry.shift.y });
    save(entry.map, false);
    refresh(n => n + 1);
    setMessage(direction < 0 ? '已撤销导图修改' : '已重做导图修改');
  }
  function undo() { restore(history.current.past, history.current.future, -1); }
  function redo() { restore(history.current.future, history.current.past, 1); }
  function centerAt(x, y, nextZoom = current.current.zoom) { pendingView.current = { x, y }; setZoom(nextZoom); refresh(n => n + 1); }
  useEffect(() => {
    if (!pendingView.current || !viewport.current || !svg.current) return;
    const view = viewport.current, canvas = svg.current;
    const target = pendingView.current; pendingView.current = null;
    const rect = canvas.getBoundingClientRect(), outer = view.getBoundingClientRect();
    view.scrollLeft += rect.left - outer.left + target.x * zoom - view.clientWidth / 2;
    view.scrollTop += rect.top - outer.top + target.y * zoom - view.clientHeight / 2;
  });
  function fit(nodes = visible.nodes, boxes = current.current.map.textBoxes) {
    const view = viewport.current;
    if (!view) return;
    const result = fitMapView(nodes, view.clientWidth, view.clientHeight, boxes);
    centerAt(result.x, result.y, result.zoom);
  }
  function changeZoom(next, point) {
    const view = viewport.current, canvas = svg.current; if (!view || !canvas) return;
    const rect = canvas.getBoundingClientRect(), outer = view.getBoundingClientRect();
    const x = point?.x ?? outer.left + view.clientWidth / 2, y = point?.y ?? outer.top + view.clientHeight / 2;
    const world = { x: (x - rect.left) / current.current.zoom, y: (y - rect.top) / current.current.zoom };
    pendingView.current = { x: world.x + (view.clientWidth / 2 - (x - outer.left)) / next, y: world.y + (view.clientHeight / 2 - (y - outer.top)) / next };
    setZoom(clamp(next, .02, 3));
  }
  useEffect(() => {
    const view = viewport.current; if (!view) return;
    const wheel = event => { if (event.ctrlKey || event.metaKey) { event.preventDefault(); if (!drag.current) changeZoom(clamp(current.current.zoom * (event.deltaY > 0 ? .9 : 1.1), .02, 3), { x: event.clientX, y: event.clientY }); } };
    view.addEventListener('wheel', wheel, { passive: false });
    return () => view.removeEventListener('wheel', wheel);
  }, [full]);
  useEffect(() => {
    const view = viewport.current; if (!view) return;
    let width = 0;
    const measure = () => {
      setViewSize(previous => previous.width === view.clientWidth && previous.height === view.clientHeight ? previous : { width: view.clientWidth, height: view.clientHeight });
      if (width !== view.clientWidth && !drag.current) {
        requestAnimationFrame(() => { if (!drag.current) fit(visibleMap(current.current.map).nodes); });
      }
      width = view.clientWidth;
    };
    measure(); const observer = new ResizeObserver(measure); observer.observe(view);
    return () => observer.disconnect();
  }, [full]);
  useEffect(() => { if (full) requestAnimationFrame(() => fit()); }, [full, focus]);
  useEffect(() => {
    const escape = event => {
      if (event.key !== 'Escape') return;
      if (drag.current || connecting) {
        cancelGesture();
        setConnecting(false); setConnectFrom(null);
      } else if (full) setFull(false);
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [full, connecting]);

  function add(shape, position) {
    const previous = current.current.map;
    const isBox = shape === 'text-box', key = isBox ? 'textBoxes' : 'nodes';
    if (previous[key].length >= (isBox ? MAX_TEXT_BOXES : 500)) return setMessage(isBox ? '一张导图最多500个文本框' : '一张导图最多500个节点，请另建一张导图');
    const node = isBox ? newMapTextBox(previous, id()) : newNode(previous.nodes, id(), shape, previous);
    const next = { ...previous, [key]: [...previous[key], node] };
    if (position) {
      const result = moveMapItems(next, [node.id], position.x - node.x, position.y - node.y);
      shiftViewport(result.shift);
      save(result.map, true, result.shift);
    } else {
      save(next);
      const size = isBox ? textBoxMetrics(node) : nodeSize(node);
      centerAt(node.x + size.width / 2, node.y + size.height / 2);
    }
    setSelection([node.id]); setSelectedEdge(null);
    if (isBox) {
      setHand(false); setConnecting(false); setConnectFrom(null);
      startEdit(node);
    }
  }
  function pickNode(event, node) {
    if (connecting) {
      if (current.current.map.textBoxes.some(box => box.id === node.id)) return setMessage('请选择要连线的节点');
      if (!connectFrom) { setConnectFrom(node.id); return; }
      const previous = current.current.map, edges = connectNodes(previous.edges, connectFrom, node.id, id(), {}, previous.nodes);
      if (edges !== previous.edges) { save({ ...previous, edges }); setSelectedEdge(edges.at(-1).id); setSelection([]); setMessage(''); }
      else setMessage('请选择不同的起点和终点');
      setConnecting(false); setConnectFrom(null); return;
    }
    setSelectedEdge(null);
    setSelection(old => event.shiftKey ? old.includes(node.id) ? old.filter(key => key !== node.id) : [...old, node.id] : old.includes(node.id) ? old : [node.id]);
  }
  function changeNode(changes) { const previous = current.current.map; save({ ...previous, nodes: previous.nodes.map(node => selection.includes(node.id) ? { ...node, ...changes } : node) }); }
  function changeTextBox(changes) {
    const previous = current.current.map;
    save({ ...previous, textBoxes: previous.textBoxes.map(box => selection.includes(box.id) ? { ...box, ...changes } : box) });
  }
  function startEdit(item) {
    editingId.current = item.id;
    setEdit({ id: item.id, text: item.text || '' });
    setSelection([item.id]);
    setSelectedEdge(null);
  }
  function finishEdit(commit, text, refocus) {
    const edited = editingId.current;
    if (!edited) return;
    editingId.current = null;
    setEdit(null);
    if (commit) {
      const previous = current.current.map;
      const key = previous.textBoxes.some(box => box.id === edited) ? 'textBoxes' : 'nodes';
      save({ ...previous, [key]: previous[key].map(item => item.id === edited ? { ...item, text } : item) });
    }
    if (refocus) viewport.current?.focus({ preventScroll: true });
  }
  function changeEdge(changes) {
    const previous = current.current.map;
    const edges = previous.edges.map(edge => edge.id === selectedEdge ? { ...edge, ...changes } : edge);
    save({ ...previous, edges });
  }
  function remove() {
    const previous = current.current.map;
    if (selectedEdge) { save({ ...previous, edges: previous.edges.filter(edge => edge.id !== selectedEdge) }); setSelectedEdge(null); return; }
    const ids = new Set(selection);
    if (!ids.size) return;
    const nodes = previous.nodes.filter(node => !ids.has(node.id));
    if (!nodes.length) return setMessage('请至少保留一个节点');
    save({ ...previous, nodes, textBoxes: previous.textBoxes.filter(box => !ids.has(box.id)), edges: previous.edges.filter(edge => !ids.has(edge.from) && !ids.has(edge.to)) }); setSelection([]);
  }
  function duplicate() {
    const previous = current.current.map;
    const selected = previous.nodes.filter(node => selection.includes(node.id));
    const selectedBoxes = previous.textBoxes.filter(box => selection.includes(box.id));
    if (!selected.length && !selectedBoxes.length) return;
    if (previous.nodes.length + selected.length > 500) return setMessage('复制后超过500个节点，请减少选择');
    if (previous.textBoxes.length + selectedBoxes.length > MAX_TEXT_BOXES) return setMessage('复制后超过500个文本框，请减少选择');
    const ids = new Map([...selected, ...selectedBoxes].map(item => [item.id, id()]));
    const bounds = mapBounds(selected, 0, selectedBoxes), all = mapBounds(previous.nodes, 50, previous.textBoxes);
    const copy = item => ({ ...item, id: ids.get(item.id), x: item.x - bounds.x + 50, y: item.y - bounds.y + all.y + all.height + 40 });
    const copies = selected.map(copy), copiedBoxes = selectedBoxes.map(copy);
    if (all.y + all.height + bounds.height + 80 > MAX_MAP_SIZE) return setMessage('已到画布边界，请整理布局后再复制');
    const edges = previous.edges.filter(edge => ids.has(edge.from) && ids.has(edge.to)).map(edge => ({ ...edge, id: id(), from: ids.get(edge.from), to: ids.get(edge.to) }));
    save({ ...previous, nodes: [...previous.nodes, ...copies], textBoxes: [...previous.textBoxes, ...copiedBoxes], edges: [...previous.edges, ...edges] });
    setSelection([...ids.values()]); fit(copies, copiedBoxes);
  }
  function arrange() { try { const next = autoLayout(current.current.map, layout); save(next); setMessage('已整理布局，可撤销恢复原位置'); requestAnimationFrame(() => fit(visibleMap(next).nodes)); } catch (error) { setMessage(error.message); } }
  function expand(axis) {
    const previous = current.current.map;
    const changes = axis === 'width' ? { width: Math.min(MAX_MAP_SIZE, previous.width + 800) } : axis === 'height' ? { height: Math.min(MAX_MAP_SIZE, previous.height + 600) } : { width: Math.min(MAX_MAP_SIZE, previous.width + 800), height: Math.min(MAX_MAP_SIZE, previous.height + 600) };
    if (Object.entries(changes).every(([key, value]) => previous[key] === value)) return setMessage('画布已到32000像素上限');
    save({ ...previous, ...changes }); setMessage('画布已扩展，原节点大小和位置保留，可滚动或拖动画布');
  }
  function coordinate(event) { const rect = svg.current.getBoundingClientRect(); return { x: (event.clientX - rect.left) / current.current.zoom, y: (event.clientY - rect.top) / current.current.zoom }; }
  function capture(event, state, target = svg.current) {
    event.preventDefault();
    event.stopPropagation();
    viewport.current.focus({ preventScroll: true });
    drag.current = { ...state, target, pointerId: event.pointerId, clientX: event.clientX, clientY: event.clientY };
    target.setPointerCapture(event.pointerId);
  }
  function nodeDown(event, node) {
    if (pinch.current || hand || event.button !== 0) return;
    viewport.current.focus({ preventScroll: true });
    event.preventDefault(); event.stopPropagation(); pickNode(event, node);
    if (connecting || event.shiftKey) return;
    const view = viewport.current;
    capture(event, { type: 'nodes', before: current.current.map, ids: selection.includes(node.id) ? selection : [node.id],
      left: view.scrollLeft, top: view.scrollTop, origin: svg.current.getBoundingClientRect(), scrollX: 0, scrollY: 0 }, event.currentTarget);
  }
  function handleDown(event, action) {
    if (pinch.current || hand || event.button !== 0) return;
    viewport.current.focus({ preventScroll: true });
    const state = { ...action, before: current.current.map };
    if (action.type === 'rotate') {
      const point = coordinate(event), size = textBoxMetrics(action.box);
      state.center = { x: action.box.x + size.width / 2, y: action.box.y + size.height / 2 };
      state.startAngle = Math.atan2(point.y - state.center.y, point.x - state.center.x);
    }
    capture(event, state);
  }
  function backgroundDown(event) {
    if (event.button !== 0 && event.button !== 1 || pinch.current) return;
    if (!hand && event.target.closest('.mindmap-node,.mindmap-text-box,.mindmap-edge,.map-handle')) return;
    if (connecting) { setConnectFrom(null); setConnecting(false); return; }
    if (selectArea && !hand && event.button === 0) {
      const start = coordinate(event);
      capture(event, { type: 'area', start });
      setArea({ ...start, width: 0, height: 0 });
    } else capture(event, { type: 'pan', left: viewport.current.scrollLeft, top: viewport.current.scrollTop, clearSelection: !hand && event.button === 0 });
  }
  function linkTarget(state, point) {
    const movingStart = state.end === 'from';
    const sourceId = state.node || (movingStart ? state.edge.to : state.edge.from);
    const source = visible.nodes.find(node => node.id === sourceId);
    const margin = 15 / zoom;
    let target, side, best = Infinity;
    for (const node of visible.nodes) {
      if (node.id === sourceId) continue;
      const box = { ...node, ...nodeSize(node) };
      if (point.x < box.x - margin || point.x > box.x + box.width + margin ||
          point.y < box.y - margin || point.y > box.y + box.height + margin) continue;
      for (const candidate of SIDES) {
        const pos = portPoint(box, candidate);
        const d = Math.hypot(pos.x - point.x, pos.y - point.y);
        if (d < best) { best = d; target = box; side = candidate; }
      }
    }
    const anchor = { ...source, ...nodeSize(source) };
    const other = target || { ...point, width: 0, height: 0 };
    const edge = { ...state.edge, ...(state.node ? { from: sourceId, fromSide: state.side } : {}),
      ...(movingStart ? { from: other.id, fromSide: side } : { to: other.id, toSide: side }) };
    const geometry = movingStart ? connectorGeometry(other, anchor, edge) : connectorGeometry(anchor, other, edge);
    return { edge, path: geometry.path, point: movingStart ? geometry.start : geometry.end, target: target?.id };
  }
  function moveNodes(state, dx, dy) {
    const result = moveMapItems(state.before, state.ids, (dx + state.scrollX) / zoom, (dy + state.scrollY) / zoom);
    state.next = result.map;
    state.shift = result.shift;
    pendingScroll.current = { left: state.left + result.shift.x * zoom + state.scrollX,
      top: state.top + result.shift.y * zoom + state.scrollY };
    setDraft(result.map);
  }
  function scrollAtEdge(state, dx, dy) {
    if (drag.current !== state || !viewport.current) return;
    const rect = viewport.current.getBoundingClientRect();
    const speed = (value, start, end) => clamp(value - clamp(value, start + 24, end - 24), -30, 30) / 3;
    const x = speed(state.clientX + dx, rect.left, rect.right);
    const y = speed(state.clientY + dy, rect.top, rect.bottom);
    if (!x && !y) { state.edgeSince = null; return; }
    // A brief pass near a border should not pan the canvas.
    state.edgeSince ??= performance.now();
    if (performance.now() - state.edgeSince < 180) {
      state.frame = requestAnimationFrame(() => scrollAtEdge(state, dx, dy));
      return;
    }
    state.scrollX += x;
    state.scrollY += y;
    moveNodes(state, dx, dy);
    state.frame = requestAnimationFrame(() => scrollAtEdge(state, dx, dy));
  }
  function move(event) {
    const state = drag.current;
    if (!state || state.pointerId !== event.pointerId || pinch.current) return;
    const dx = event.clientX - state.clientX, dy = event.clientY - state.clientY;
    if (!state.moved && Math.hypot(dx, dy) < 2) return;
    state.moved = true;
    if (state.type === 'pan') {
      viewport.current.scrollLeft = state.left - dx;
      viewport.current.scrollTop = state.top - dy;
      return;
    }
    const point = coordinate(event);
    if (state.type === 'area') {
      state.area = { x: Math.min(point.x, state.start.x), y: Math.min(point.y, state.start.y),
        width: Math.abs(point.x - state.start.x), height: Math.abs(point.y - state.start.y) };
      setArea(state.area);
    } else if (state.type === 'nodes') {
      cancelAnimationFrame(state.frame);
      moveNodes(state, dx, dy);
      if (event.type === 'pointermove') state.frame = requestAnimationFrame(() => scrollAtEdge(state, dx, dy));
    } else if (state.type === 'bend') {
      const bend = { x: clamp(point.x - state.center.x, -MAX_MAP_SIZE, MAX_MAP_SIZE),
        y: clamp(point.y - state.center.y, -MAX_MAP_SIZE, MAX_MAP_SIZE) };
      state.next = { ...state.before, edges: state.before.edges.map(edge => edge.id === state.edge.id ? { ...edge, bend } : edge) };
      setDraft(state.next);
    } else if (state.type === 'rotate' || state.type === 'resize') {
      let changedBox;
      if (state.type === 'resize') {
        changedBox = resizeMapTextBox(state.box, state.horizontal, state.vertical, dx / zoom, dy / zoom);
      } else {
        const delta = (Math.atan2(point.y - state.center.y, point.x - state.center.x) - state.startAngle) * 180 / Math.PI;
        const degrees = state.box.angle + delta;
        changedBox = { ...state.box, angle: textBoxAngle(event.shiftKey ? Math.round(degrees / 15) * 15 : degrees) };
      }
      state.next = normalizeMap({ ...state.before, textBoxes: state.before.textBoxes.map(box =>
        box.id === state.box.id ? changedBox : box) });
      setDraft(state.next);
    } else setPreview(linkTarget(state, point));
  }
  function cancelGesture() {
    const state = drag.current;
    if (state?.type === 'nodes' && state.moved) {
      cancelAnimationFrame(state.frame);
      pendingScroll.current = { left: state.left, top: state.top };
    }
    drag.current = null;
    setDraft(null); setArea(null); setPreview(null);
    if (state?.target.hasPointerCapture(state.pointerId)) state.target.releasePointerCapture(state.pointerId);
  }
  function finish(event) {
    const state = drag.current;
    if (state?.pointerId !== event.pointerId) return;
    if (event.type !== 'pointerup') { cancelGesture(); return; }
    move(event);
    if (state.next) save(state.next, true, state.shift);
    if (state.type === 'pan' && !state.moved && state.clearSelection) {
      setSelection([]);
      setSelectedEdge(null);
    }
    if (state.area) {
      const box = state.area;
      setSelectedEdge(null);
      const intersects = rect => rect.x < box.x + box.width && rect.x + rect.width > box.x &&
        rect.y < box.y + box.height && rect.y + rect.height > box.y;
      setSelection([
        ...visible.nodes.filter(node => intersects({ ...node, ...nodeSize(node) })),
        ...visible.textBoxes.filter(item => intersects(textBoxBounds(item))),
      ].map(item => item.id));
    }
    if (state.moved && (state.type === 'port' || state.type === 'endpoint')) {
      const { edge, target } = linkTarget(state, coordinate(event));
      if (target) {
        const key = edge.id || id();
        const edges = connectNodes(state.before.edges, edge.from, edge.to, key, { fromSide: edge.fromSide, toSide: edge.toSide }, state.before.nodes);
        if (edges === state.before.edges) setMessage('请选择不同的起点和终点');
        else {
          save({ ...state.before, edges });
          setSelectedEdge(key); setSelection([]); setMessage('');
        }
      }
    }
    drag.current = null;
    setDraft(null); setArea(null); setPreview(null);
    if (state.target.hasPointerCapture(event.pointerId)) state.target.releasePointerCapture(event.pointerId);
  }
  function touchDown(event) {
    if (event.pointerType !== 'touch') return;
    pointerTouches.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointerTouches.current.size === 2) {
      cancelGesture();
      const [a, b] = [...pointerTouches.current.values()];
      pinch.current = { distance: Math.hypot(a.x - b.x, a.y - b.y), zoom: current.current.zoom };
      event.stopPropagation();
    }
  }
  function touchMove(event) {
    if (!pointerTouches.current.has(event.pointerId)) return;
    pointerTouches.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pinch.current && pointerTouches.current.size === 2) { event.preventDefault(); event.stopPropagation(); const [a, b] = [...pointerTouches.current.values()]; changeZoom(clamp(pinch.current.zoom * Math.hypot(a.x - b.x, a.y - b.y) / Math.max(1, pinch.current.distance), .02, 3), { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }); }
  }
  function touchUp(event) { pointerTouches.current.delete(event.pointerId); if (pinch.current) { pinch.current = null; drag.current = null; } }
  function keyboard(event) {
    if (drag.current || event.target.closest('input,textarea,select,button') || event.target.isContentEditable) return;
    const ctrl = event.ctrlKey || event.metaKey;
    if (ctrl && event.key.toLowerCase() === 'z') { event.preventDefault(); event.stopPropagation(); if (event.shiftKey) redo(); else undo(); }
    else if (ctrl && event.key.toLowerCase() === 'y') { event.preventDefault(); event.stopPropagation(); redo(); }
    else if (ctrl && event.key.toLowerCase() === 'a') { event.preventDefault(); event.stopPropagation(); setSelection([...visible.nodes, ...visible.textBoxes].map(item => item.id)); }
    else if (ctrl && event.key.toLowerCase() === 'd') { event.preventDefault(); event.stopPropagation(); duplicate(); }
    else if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); event.stopPropagation(); remove(); }
    else if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key) && selection.length) {
      event.preventDefault(); const step = event.shiftKey ? 20 : 4, dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0, dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0;
      const previous = current.current.map;
      const result = moveMapItems(previous, selection, dx, dy);
      shiftViewport(result.shift);
      save(result.map, true, result.shift);
    }
  }
  function findNode() {
    const matches = item => item.text?.toLocaleLowerCase().includes(query.toLocaleLowerCase());
    const box = visible.textBoxes.find(matches), node = visible.nodes.find(matches);
    if (!query.trim() || !node && !box) return setMessage('没有找到匹配的节点或文本框，可先展开全部');
    const item = node || box, size = node ? nodeSize(node) : textBoxMetrics(box);
    setSelection([item.id]); setSelectedEdge(null);
    centerAt(item.x + size.width / 2, item.y + size.height / 2, Math.max(.65, zoom));
  }
  async function importMap(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const { parseMindMapFile } = await import('./mindMapExport');
      const next = parseMindMapFile(await file.text());
      if (!next.nodes.length) throw new Error('导图必须至少有一个节点');
      if (!confirm('导入后替换当前导图，可撤销恢复，是否继续？')) return;
      save(next); setSelection([next.nodes[0].id]); setSelectedEdge(null);
      requestAnimationFrame(() => fit(visibleMap(next).nodes, next.textBoxes));
      setMessage('导图已导入');
    } catch (error) { setMessage(error.message); }
  }
  async function exportMap() { setExporting(true); try { const { exportMindMap } = await import('./mindMapExport'); await exportMindMap(current.current.map, format); setMessage('已导出完整导图（包括折叠内容）'); } catch (error) { setMessage(error.message); } finally { setExporting(false); } }

  const editor = <div className={`mindmap mindmap-editor-v2 ${full ? 'mindmap-fullscreen' : ''} ${focus ? 'mindmap-focus' : ''}`} role="region" aria-label="思维导图编辑器" onKeyDown={keyboard}>
    <div className="mindmap-tools">
      <div className="mindmap-shapes" role="group" aria-label="拖入节点图形">{SHAPES.map(shape => <button key={shape} type="button" draggable title={`拖入${shapeNames[shape]}节点，或点击添加`} aria-label={`添加${shapeNames[shape]}节点`} onDragStart={event => event.dataTransfer.setData(dragShape, shape)} onClick={() => add(shape)}><span className={`mindmap-shape-icon shape-${shape}`}/>{shapeNames[shape]}</button>)}
        <button type="button" draggable title="拖到画布指定位置，或点击添加" aria-label="添加文本框" onDragStart={event => event.dataTransfer.setData(dragShape, 'text-box')} onClick={() => add('text-box')}><Type size={16}/>文本框</button>
      </div>
      <button type="button" className={connecting ? 'active' : ''} aria-label="连接节点" aria-pressed={connecting} onClick={() => { setHand(false); setSelectArea(false); setConnecting(!connecting); setConnectFrom(null); setSelectedEdge(null); }}><Link2 size={16}/>连线</button>
      <button type="button" aria-label={chosenBox ? '复制选中文本框' : '复制选中节点'} disabled={!selection.length} onClick={duplicate}><Copy size={16}/></button>
      <button type="button" aria-label={selectedEdge ? '删除连接线' : chosenBox ? '删除文本框' : '删除节点'} disabled={!selectedEdge && !selection.length} onClick={remove}><Trash2 size={16}/></button>
      <button type="button" aria-label="撤销导图操作" disabled={!history.current.past.length} onClick={undo}><Undo2 size={16}/></button><button type="button" aria-label="重做导图操作" disabled={!history.current.future.length} onClick={redo}><Redo2 size={16}/></button>
      <button type="button" aria-pressed={focus} onClick={() => setFocus(!focus)}>{focus ? '显示全部工具' : '专注画布'}</button>
      <button type="button" className="mindmap-expand" aria-label={full ? '退出全屏' : '全屏编辑'} onClick={() => setFull(!full)}>{full ? <Minimize2 size={16}/> : <Maximize2 size={16}/>}</button>
    </div>
    <div className="mindmap-tools mindmap-view-tools">
      <button type="button" aria-label="扩展画布" onClick={() => expand('both')}><Plus size={16}/>扩展画布</button><button type="button" aria-label="横向扩展画布" onClick={() => expand('width')}>加宽</button><button type="button" aria-label="纵向扩展画布" onClick={() => expand('height')}>加高</button>
      <select aria-label="自动布局方向" value={layout} onChange={event => setLayout(event.target.value)}><option value="balanced">两侧紧凑</option><option value="right">向右树形</option><option value="down">向下树形</option><option value="grid">网格整理</option></select><button type="button" onClick={arrange}>自动排版</button><button type="button" onClick={() => { try { const next = autoLayout(styleMindMap(current.current.map, true), layout); save(next); requestAnimationFrame(() => fit(visibleMap(next).nodes)); setMessage('已整理布局和默认样式，可撤销'); } catch (error) { setMessage(error.message); } }}>紧凑美化</button>
      <button type="button" className={hand ? 'active' : ''} aria-label="拖动画布" aria-pressed={hand} onClick={() => { setConnecting(false); setHand(!hand); setSelectArea(false); }}><Hand size={16}/></button><button type="button" className={selectArea ? 'active' : ''} aria-label="框选导图节点" aria-pressed={selectArea} onClick={() => { setSelectArea(!selectArea); setHand(false); }}><Scan size={16}/></button>
      <button type="button" aria-label="缩小导图" disabled={zoom <= .02} onClick={() => changeZoom(Math.max(.02, zoom / 1.25))}><Minus size={16}/></button><output aria-label="导图缩放">{Math.round(zoom * 100)}%</output><button type="button" aria-label="放大导图" disabled={zoom >= 3} onClick={() => changeZoom(Math.min(3, zoom * 1.25))}><Plus size={16}/></button>
      <button type="button" onClick={() => fit()}>适应内容</button><button type="button" onClick={() => changeZoom(1)}>100%</button>
    </div>
    <div className="mindmap-properties">
      {chosenEdge ? <>
         {['fromSide', 'toSide'].map(key => <label key={key}>{key === 'fromSide' ? '起点' : '终点'}
          <select aria-label={key === 'fromSide' ? '起点位置' : '终点位置'} value={chosenEdge[key] || 'auto'} onChange={event => changeEdge({ [key]: event.target.value })}>
            {Object.entries(sideNames).map(([side, name]) => <option key={side} value={side}>{name}</option>)}
          </select></label>)}
        <button type="button" onClick={() => changeEdge({ fromSide: 'auto', toSide: 'auto', bend: undefined })}>恢复自动走线</button>
        <button type="button" onClick={() => changeEdge({ from: chosenEdge.to, to: chosenEdge.from, fromSide: chosenEdge.toSide, toSide: chosenEdge.fromSide })}>反向</button>
        <label>连线文字<input aria-label="连线文字" maxLength={300} value={chosenEdge.text || ''} onChange={event => changeEdge({ text: event.target.value })}/></label>
        <MapNumberField key={chosenEdge.id} label="字号" name="连线字号" value={chosenEdge.fontSize ?? 13} range={MAP_FONT_SIZE} onChange={fontSize => changeEdge({ fontSize })}/>
        <label>线条<select aria-label="连接线样式" value={chosenEdge.style || 'curve'} onChange={event => changeEdge({ style: event.target.value })}>{Object.entries(styles).map(([key, name]) => <option key={key} value={key}>{name}</option>)}</select></label>
        <label>颜色<input type="color" aria-label="连接线颜色" value={chosenEdge.color || '#618e90'} onChange={event => changeEdge({ color: event.target.value })}/></label>
        <label>粗细<input type="range" aria-label="连接线粗细" min="1" max="8" value={chosenEdge.width || 2} onChange={event => changeEdge({ width: Number(event.target.value) })}/></label>
        <label><input type="checkbox" aria-label="连接线箭头" checked={!!chosenEdge.arrow} onChange={event => changeEdge({ arrow: event.target.checked })}/>箭头</label><label><input type="checkbox" aria-label="连接线虚线" checked={!!chosenEdge.dashed} onChange={event => changeEdge({ dashed: event.target.checked })}/>虚线</label>
      </> : chosenBox ? <>
        <label className="map-text-field">文本框文字<textarea aria-label="文本框文字" maxLength={1000} value={chosenBox.text} onChange={event => changeTextBox({ text: event.target.value })}/></label>
        <label>角度<input key={`${chosenBox.id}:${chosenBox.angle}`} type="number" step="0.1" aria-label="文本框角度" defaultValue={chosenBox.angle}
          onBlur={event => {
            const angle = event.currentTarget.valueAsNumber;
            if (Number.isFinite(angle)) changeTextBox({ angle: textBoxAngle(angle) });
            event.currentTarget.value = Number.isFinite(angle) ? textBoxAngle(angle) : chosenBox.angle;
          }} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); } }}/><span>°</span></label>
        <MapNumberField key={chosenBox.id + '-width'} label="宽度" name="文本框宽度" value={chosenBoxSize.width} range={TEXT_BOX_WIDTH} onChange={width => changeTextBox({ width })}/>
        <MapNumberField key={chosenBox.id + '-height'} label="高度" name="文本框高度" value={chosenBoxSize.height} range={TEXT_BOX_HEIGHT}
          onChange={height => {
            const nextHeight = Math.max(chosenBoxSize.minHeight, height);
            changeTextBox({ height });
            if (nextHeight !== height) setMessage(`当前文字至少需要 ${nextHeight} 的高度。拉宽文本框或缩小字号可降低所需高度。`);
            else setMessage('');
            return nextHeight;
          }}/>
        <MapNumberField key={chosenBox.id + '-font'} label="字号" name="文本框字号" value={chosenBox.fontSize} range={MAP_FONT_SIZE} onChange={fontSize => changeTextBox({ fontSize })}/>
        <label>文字色<input type="color" aria-label="文本框文字色" value={chosenBox.textColor || '#254c50'} onChange={event => changeTextBox({ textColor: event.target.value })}/></label>
        <label>底色<input type="color" aria-label="文本框底色" value={chosenBox.fill || '#ffffff'} onChange={event => changeTextBox({ fill: event.target.value })}/></label>
        {chosenBox.fill && <button type="button" onClick={() => changeTextBox({ fill: undefined })}>透明底色</button>}
        <label><input type="checkbox" aria-label="显示文本框边框" checked={!!chosenBox.border} onChange={event => changeTextBox({ border: event.target.checked })}/>显示边框</label>
        <label><input type="checkbox" checked={!!chosenBox.bold} onChange={event => changeTextBox({ bold: event.target.checked })}/>加粗</label>
      </> : chosen ? <>
        <label className="map-text-field">节点文字<textarea aria-label="节点文字" maxLength={1000} value={chosen.text || ''} onChange={event => changeNode({ text: event.target.value })}/></label>
        <label>形状<select aria-label="节点形状" value={chosen.shape || 'rectangle'} onChange={event => changeNode({ shape: event.target.value })}>{SHAPES.map(shape => <option key={shape} value={shape}>{shapeNames[shape]}</option>)}</select></label>
        <label>宽度<input type="number" aria-label="节点宽度" min={86} max={640} value={chosen.width || nodeSize(chosen).width} onChange={event => { const width = Number(event.target.value); if (width >= 86 && width <= 640) changeNode({ width }); }}/></label>
        <MapNumberField key={chosen.id} label="字号" name="节点字号" value={chosen.fontSize || 15} range={MAP_FONT_SIZE} onChange={fontSize => changeNode({ fontSize })}/>
        <label>底色<input type="color" aria-label="节点底色" value={chosen.fill || '#ffffff'} onChange={event => changeNode({ fill: event.target.value })}/></label><label>文字色<input type="color" aria-label="节点文字色" value={chosen.textColor || '#254c50'} onChange={event => changeNode({ textColor: event.target.value })}/></label><label>边框<input type="color" aria-label="节点边框色" value={chosen.color || '#83aaa9'} onChange={event => changeNode({ color: event.target.value })}/></label>
        <button type="button" className={chosen.bold ? 'active' : ''} onClick={() => changeNode({ bold: !chosen.bold })}>加粗节点</button><button type="button" onClick={() => changeNode({ collapsed: !chosen.collapsed })}>{chosen.collapsed ? '展开选中分支' : '折叠选中分支'}</button>
      </> : <span>双击节点或文本框修改文字，点击连线查看属性。</span>}
      {selection.length > 1 && <span>已选择{selection.length}项</span>}
      {connecting && <span className="mindmap-connect-status">{connectFrom ? '选择终点节点' : '选择起点节点'}<button type="button" aria-label="取消连线" onClick={() => { setConnecting(false); setConnectFrom(null); }}><X size={14}/></button></span>}
    </div>
    <div className="mindmap-tools mindmap-file-tools"><div className="map-search"><input aria-label="查找导图节点" value={query} onChange={event => setQuery(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); findNode(); } }}/><button type="button" aria-label="定位匹配节点" onClick={findNode}><Search size={15}/></button></div><button type="button" onClick={() => { save({ ...current.current.map, nodes: current.current.map.nodes.map(node => ({ ...node, collapsed: false })) }); }}>展开全部</button>
      <select aria-label="导图导出格式" value={format} onChange={event => setFormat(event.target.value)}><option value="svg">SVG矢量图</option><option value="png">PNG图片</option><option value="json">JSON可编辑文件</option></select><button type="button" disabled={exporting} onClick={exportMap}><Download size={15}/>{exporting ? '正在导出' : '导出导图'}</button><button type="button" data-assistant-file="" onClick={() => fileInput.current.click()}><Upload size={15}/>导入导图</button>
      <input type="file" hidden ref={fileInput} accept=".json,application/json" onChange={importMap}/>
    </div>
    <div className="map-summary"><span>{map.nodes.length}个节点 · {map.edges.length}条线{map.textBoxes.length > 0 && ` · ${map.textBoxes.length}个文本框`} · 画布{Math.ceil(map.width)} × {Math.ceil(map.height)}{visible.hiddenCount ? ` · 已折叠${visible.hiddenCount}个节点` : ''}</span>{overlaps && <button type="button" onClick={arrange}>检测到重叠，点击自动排版</button>}</div>
    {message && <p className="map-feedback" role="status">{message}</p>}
    <div ref={viewport} className="mindmap-viewport" tabIndex={0} aria-label="导图视区" onPointerDownCapture={touchDown} onPointerMoveCapture={touchMove} onPointerUpCapture={touchUp} onPointerCancelCapture={touchUp}>
      <div className="mindmap-stage" onPointerDown={backgroundDown}
        style={{ width: display.width * zoom + viewSize.width, height: display.height * zoom + viewSize.height, padding: `${viewSize.height / 2}px ${viewSize.width / 2}px` }}
        onDragOver={event => { if ([...event.dataTransfer.types].includes(dragShape)) event.preventDefault(); }}
        onDrop={event => { const shape = event.dataTransfer.getData(dragShape); if (SHAPES.includes(shape) || shape === 'text-box') { event.preventDefault(); add(shape, coordinate(event)); } }}>
        <svg ref={svg} style={{ width: display.width * zoom, height: display.height * zoom }} width={display.width * zoom} height={display.height * zoom} viewBox={`0 0 ${display.width} ${display.height}`} aria-label="思维导图画布"
          onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}>
          <rect width={map.width} height={map.height} fill="transparent"/>
          <MapElements nodes={visible.nodes} edges={visible.edges} textBoxes={visible.textBoxes} selected={selection}
            selectedEdge={selectedEdge} search={query} interactive zoom={zoom} onHandle={handleDown} preview={preview}
            showPorts={!hand && !connecting && !selectArea} onNodeDown={nodeDown}
            edit={edit} onEditChange={text => setEdit(current => current && { ...current, text })} onEditFinish={finishEdit}
            onNodeDoubleClick={node => { if (!hand && !connecting) startEdit(node); }}
            onNodeKey={(event, node) => {
              if (event.key === 'F2') { event.preventDefault(); startEdit(node); }
              if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); pickNode(event, node); }
            }}
            onEdge={edge => { setSelectedEdge(edge); setSelection([]); setConnecting(false); }}
            onFold={node => { const previous = current.current.map; save({ ...previous, nodes: previous.nodes.map(item => item.id === node.id ? { ...item, collapsed: !item.collapsed } : item) }); }}/>
          {area && <rect x={area.x} y={area.y} width={area.width} height={area.height} fill="#237f7a22" stroke="#237f7a" strokeDasharray="5 3" pointerEvents="none"/>}
        </svg>
      </div>
    </div>
    <small className="map-hint">双击节点或文本框编辑文字，Enter 保存，Shift+Enter 换行 · 拖文本框四角调整大小，上方手柄旋转 · 拖节点边缘圆点连线 · 空白处拖动平移 · Ctrl/⌘+滚轮或双指缩放 · Shift点选/框选多选 · 方向键微调 · Ctrl/⌘+Z撤销</small>
  </div>;
  return full ? createPortal(editor, document.body) : editor;
}

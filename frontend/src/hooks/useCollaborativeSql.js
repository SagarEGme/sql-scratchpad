import { useCallback, useEffect, useRef, useState } from 'react';
import * as Y from 'yjs';

const FRAME_YJS = 0x01;
const FRAME_JSON = 0x02;

function shiftCursorAcrossDelta(pos, delta) {
  let cursor = pos;
  let index = 0;

  for (const op of delta) {
    if (op.retain) {
      index += op.retain;
    } else if (typeof op.insert === 'string') {
      const insertedLen = op.insert.length;
      if (index <= cursor) {
        cursor += insertedLen;
      }
      index += insertedLen;
    } else if (op.delete) {
      const deletedLen = op.delete;
      if (index < cursor) {
        cursor -= Math.min(deletedLen, cursor - index);
      }
    }
  }

  return Math.max(0, cursor);
}

export function useCollaborativeSql({ onServerEvent }) {
  const textareaRef = useRef(null);
  const ydocRef = useRef(null);
  const ytextRef = useRef(null);
  const wsRef = useRef(null);
  const isApplyingRemoteRef = useRef(false);
  const eventHandlerRef = useRef(onServerEvent);
  eventHandlerRef.current = onServerEvent;

  const [sql, setSql] = useState('SELECT * FROM users;');
  const [wsStatus, setWsStatus] = useState('Connecting...');

  useEffect(() => {
    const ydoc = new Y.Doc();
    const ytext = ydoc.getText('sql');
    ydocRef.current = ydoc;
    ytextRef.current = ytext;

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    // const wsUrl = `${protocol}//${window.location.host}/ws`;
    const wsUrl = 'ws://localhost:3000/ws'
    const ws = new WebSocket(wsUrl);
    ws.binaryType = 'arraybuffer';
    wsRef.current = ws;

    const handleYTextChange = (event, transaction) => {
      if (transaction.origin === 'local-textarea') {
        setSql(ytext.toString());
        return;
      }

      const el = textareaRef.current;
      const prevStart = el ? el.selectionStart : 0;
      const prevEnd = el ? el.selectionEnd : 0;
      const wasFocused = el && document.activeElement === el;

      isApplyingRemoteRef.current = true;
      setSql(ytext.toString());

      requestAnimationFrame(() => {
        if (textareaRef.current && wasFocused) {
          const nextStart = shiftCursorAcrossDelta(prevStart, event.delta);
          const nextEnd = shiftCursorAcrossDelta(prevEnd, event.delta);
          textareaRef.current.setSelectionRange(nextStart, nextEnd);
        }
        isApplyingRemoteRef.current = false;
      });
    };

    const handleDocUpdate = (update, origin) => {
      if (origin === 'remote-ws') return;
      if (ws.readyState === WebSocket.OPEN) {
        const frame = new Uint8Array(1 + update.length);
        frame[0] = FRAME_YJS;
        frame.set(update, 1);
        ws.send(frame);
      }
    };

    ytext.observe(handleYTextChange);
    ydoc.on('update', handleDocUpdate);

    ws.onopen = () => {
      setWsStatus('Connected');
    };

    ws.onclose = () => {
      setWsStatus('Disconnected');
    };

    ws.onerror = () => {
      setWsStatus('Connection error');
    };

    ws.onmessage = (event) => {
      const bytes = new Uint8Array(event.data);
      if (bytes.length < 2) return;

      const frameType = bytes[0];
      const payload = bytes.subarray(1);

      if (frameType === FRAME_YJS) {
        Y.applyUpdate(ydoc, payload, 'remote-ws');
        return;
      }

      if (frameType === FRAME_JSON) {
        try {
          const text = new TextDecoder().decode(payload);
          const msg = JSON.parse(text);
          eventHandlerRef.current?.(msg);
        } catch {
          // Ignore malformed control packet
        }
      }
    };

    return () => {
      ytext.unobserve(handleYTextChange);
      ydoc.off('update', handleDocUpdate);
      ws.close();
      ydoc.destroy();
    };
  }, []);

  // Compute minimal diff between previous textarea value and new value so Y.Text
  // records exact insert/delete deltas rather than wiping the whole string.
  const handleSqlChange = useCallback((nextValue) => {
    if (isApplyingRemoteRef.current) return;
    const ytext = ytextRef.current;
    const ydoc = ydocRef.current;
    if (!ytext || !ydoc) return;

    const prevValue = ytext.toString();
    if (prevValue === nextValue) return;

    let prefixLen = 0;
    while (
      prefixLen < prevValue.length &&
      prefixLen < nextValue.length &&
      prevValue[prefixLen] === nextValue[prefixLen]
    ) {
      prefixLen++;
    }

    let suffixLen = 0;
    while (
      suffixLen < prevValue.length - prefixLen &&
      suffixLen < nextValue.length - prefixLen &&
      prevValue[prevValue.length - 1 - suffixLen] === nextValue[nextValue.length - 1 - suffixLen]
    ) {
      suffixLen++;
    }

    const deleteCount = prevValue.length - prefixLen - suffixLen;
    const insertedText = nextValue.slice(prefixLen, nextValue.length - suffixLen);

    ydoc.transact(() => {
      if (deleteCount > 0) {
        ytext.delete(prefixLen, deleteCount);
      }
      if (insertedText.length > 0) {
        ytext.insert(prefixLen, insertedText);
      }
    }, 'local-textarea');
  }, []);

  const sendControlMessage = useCallback((payloadObj) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    const jsonBytes = new TextEncoder().encode(JSON.stringify(payloadObj));
    const frame = new Uint8Array(1 + jsonBytes.length);
    frame[0] = FRAME_JSON;
    frame.set(jsonBytes, 1);
    ws.send(frame);
    return true;
  }, []);

  return {
    sql,
    wsStatus,
    textareaRef,
    handleSqlChange,
    sendControlMessage
  };
}

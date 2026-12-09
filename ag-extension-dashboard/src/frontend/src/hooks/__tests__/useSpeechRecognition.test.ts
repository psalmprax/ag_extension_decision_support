import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useSpeechRecognition } from '../useSpeechRecognition';

class FakeRecognition {
  static last: FakeRecognition | null = null;
  continuous = true;
  interimResults = false;
  lang = '';
  onresult: ((event: unknown) => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  start = vi.fn();
  stop = vi.fn();
  abort = vi.fn();
  constructor() {
    FakeRecognition.last = this;
  }
}

function result(transcript: string, isFinal: boolean) {
  return Object.assign([{ transcript }], { isFinal });
}

function handlers() {
  return { onResult: vi.fn(), onError: vi.fn(), onEnd: vi.fn() };
}

describe('useSpeechRecognition', () => {
  afterEach(() => {
    delete (window as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition;
    FakeRecognition.last = null;
  });

  it('reports no support where the browser has no speech recognition', () => {
    const options = handlers();
    const { result: hook } = renderHook(() => useSpeechRecognition(options));
    expect(hook.current.isSupported).toBe(false);
    hook.current.start();
    expect(options.onError).toHaveBeenCalledWith('not-supported');
  });

  it('passes on interim text, then the final text, and errors and the end', () => {
    Object.assign(window, { webkitSpeechRecognition: FakeRecognition });
    const options = handlers();
    const { result: hook, unmount } = renderHook(() => useSpeechRecognition(options));
    const recognition = FakeRecognition.last!;
    expect(recognition.continuous).toBe(false);
    expect(recognition.interimResults).toBe(true);

    hook.current.start();
    expect(recognition.start).toHaveBeenCalled();
    recognition.onresult!({ resultIndex: 0, results: [result('plant the', false)] });
    expect(options.onResult).toHaveBeenLastCalledWith('plant the', false);
    recognition.onresult!({ resultIndex: 0, results: [result('plant the maize', true), result(' now', false)] });
    expect(options.onResult).toHaveBeenLastCalledWith('plant the maize', true);

    recognition.onerror!({ error: 'no-speech' });
    expect(options.onError).toHaveBeenCalledWith('no-speech');
    recognition.onend!();
    expect(options.onEnd).toHaveBeenCalled();

    unmount();
    expect(recognition.abort).toHaveBeenCalled();
  });
});

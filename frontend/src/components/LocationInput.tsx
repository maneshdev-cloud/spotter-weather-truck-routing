import { useEffect, useId, useRef, useState } from 'react';
import { MapPin } from 'lucide-react';
import { geocodeSearch } from '../api';
import type { PlaceOption } from '../types';

interface Props {
  label: string;
  placeholder: string;
  value: string;
  invalid?: boolean;
  onChangeText: (text: string) => void;
  onSelectPlace: (place: PlaceOption) => void;
}

export function LocationInput({
  label,
  placeholder,
  value,
  invalid,
  onChangeText,
  onSelectPlace,
}: Props) {
  const inputId = useId();
  const [options, setOptions] = useState<PlaceOption[]>([]);
  const [nonUsMsg, setNonUsMsg] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [open, setOpen] = useState(false);
  const timerRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const reqSeqRef = useRef(0);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleOutside(e: MouseEvent) {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener('mousedown', handleOutside);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      abortRef.current?.abort();
    };
  }, []);

  function runSearch(q: string) {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    abortRef.current?.abort();
    if (q.length < 2) {
      setOptions([]);
      setNonUsMsg(null);
      setSearching(false);
      setOpen(false);
      return;
    }

    const mySeq = ++reqSeqRef.current;
    setSearching(true);
    setOpen(true);

    timerRef.current = window.setTimeout(async () => {
      const ac = new AbortController();
      abortRef.current = ac;
      try {
        const res = await geocodeSearch(q, ac.signal);
        if (reqSeqRef.current !== mySeq) return;
        setOptions(res.results);
        setNonUsMsg(res.non_us_message);
        setSearching(false);
        setOpen(res.results.length > 0 || Boolean(res.non_us_message));
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (reqSeqRef.current !== mySeq) return;
        setOptions([]);
        setNonUsMsg(null);
        setSearching(false);
        setOpen(false);
      }
    }, 180);
  }

  function handleUserInput(nextValue: string) {
    onChangeText(nextValue);
    setNonUsMsg(null);
    runSearch(nextValue.trim());
  }

  function pickOption(opt: PlaceOption) {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    abortRef.current?.abort();
    setSearching(false);
    setNonUsMsg(null);
    setOpen(false);
    onSelectPlace(opt);
  }

  return (
    <div className={`field ${invalid ? 'field-invalid' : ''}`} ref={boxRef}>
      <label className="field-label" htmlFor={inputId}>
        {label}
      </label>
      <div className="input-wrap">
        <MapPin size={15} className="input-icon" />
        <input
          id={inputId}
          type="text"
          value={value}
          placeholder={placeholder}
          onFocus={() => {
            if (options.length > 0 || nonUsMsg) {
              setOpen(true);
            } else if (value.trim().length >= 2) {
              runSearch(value.trim());
            }
          }}
          onChange={(e) => handleUserInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setOpen(false);
          }}
          autoComplete="off"
        />
      </div>
      {open && (searching || options.length > 0 || nonUsMsg) && (
        <ul className="autocomplete-list" role="listbox">
          {searching && options.length === 0 && !nonUsMsg && (
            <li className="autocomplete-searching">Finding US locations…</li>
          )}
          {nonUsMsg && options.length === 0 ? (
            <li className="autocomplete-notice">{nonUsMsg}</li>
          ) : (
            options.map((opt, i) => (
              <li key={`${opt.lat}-${opt.lon}-${i}`}>
                <button
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    pickOption(opt);
                  }}
                  onClick={() => pickOption(opt)}
                >
                  <span className="opt-label">{opt.label}</span>
                  <span className="opt-coords tabular">
                    {opt.lat.toFixed(2)}, {opt.lon.toFixed(2)}
                  </span>
                </button>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}

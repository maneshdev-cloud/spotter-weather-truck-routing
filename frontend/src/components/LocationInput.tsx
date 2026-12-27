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
  const [open, setOpen] = useState(false);
  const timerRef = useRef<number | null>(null);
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
    };
  }, []);

  function handleUserInput(nextValue: string) {
    onChangeText(nextValue);
    setNonUsMsg(null);
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    const q = nextValue.trim();
    if (q.length < 2) {
      setOptions([]);
      setOpen(false);
      return;
    }
    timerRef.current = window.setTimeout(async () => {
      try {
        const res = await geocodeSearch(q);
        setOptions(res.results);
        setNonUsMsg(res.non_us_message);
        setOpen(res.results.length > 0 || Boolean(res.non_us_message));
      } catch {
        setOptions([]);
        setNonUsMsg(null);
        setOpen(false);
      }
    }, 280);
  }

  return (
    <div className={`field ${invalid ? 'field-invalid' : ''}`} ref={boxRef}>
      <label className="field-label" htmlFor={inputId}>{label}</label>
      <div className="input-wrap">
        <MapPin size={15} className="input-icon" />
        <input
          id={inputId}
          type="text"
          value={value}
          placeholder={placeholder}
          onChange={(e) => handleUserInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setOpen(false);
          }}
          autoComplete="off"
        />
      </div>
      {open && (options.length > 0 || nonUsMsg) && (
        <ul className="autocomplete-list">
          {nonUsMsg && options.length === 0 ? (
            <li className="autocomplete-notice">{nonUsMsg}</li>
          ) : (
            options.map((opt, i) => (
              <li key={`${opt.lat}-${opt.lon}-${i}`}>
                <button
                  type="button"
                  onClick={() => {
                    onSelectPlace(opt);
                    setNonUsMsg(null);
                    setOpen(false);
                  }}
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

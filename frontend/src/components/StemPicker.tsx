import { AudioLines, Check, Info } from "lucide-react";
import { CHOICES, describeInstruments, REST, stemStyle } from "../lib/stems";

interface Props {
  value: string[];
  onChange: (stems: string[]) => void;
  /** Instrumentos reconocidos en la canción. */
  instruments: string[] | null;
}

/** Pistas que se quieren por separado. */
export function StemPicker({ value, onChange, instruments }: Props) {
  const heard = describeInstruments(instruments ?? []);
  const rest = CHOICES.filter((name) => !value.includes(name)).map((name) =>
    stemStyle(name).label.toLowerCase(),
  );

  return (
    <div>
      <div role="group" aria-label="Pistas" className="flex flex-wrap gap-2">
        {CHOICES.map((name) => {
          const { label, color } = stemStyle(name);
          const on = value.includes(name);
          return (
            <button
              key={name}
              type="button"
              aria-pressed={on}
              onClick={() =>
                onChange(on ? value.filter((n) => n !== name) : [...value, name])
              }
              className={`flex min-h-11 items-center gap-2.5 rounded-lg pr-4 pl-3 text-[0.9375rem] font-medium transition-colors ${
                on ? "bg-line" : "bg-raised text-dim hover:text-ink"
              }`}
            >
              <span
                aria-hidden
                className="grid size-5 place-items-center rounded-[5px] border-2 text-console"
                style={{
                  borderColor: `var(${color})`,
                  background: on ? `var(${color})` : "transparent",
                }}
              >
                {on && <Check size={14} strokeWidth={4} />}
              </span>
              {label}
              {heard.choices.includes(name) && (
                <AudioLines size={16} role="img" aria-label="Se oye en la canción" />
              )}
            </button>
          );
        })}
      </div>
      <div role="status" className="mt-3 max-w-xl text-sm">
        {instruments === null ? (
          <p className="text-dim">
            Buscando qué instrumentos suenan. Puedes elegir sin esperar.
          </p>
        ) : instruments.length === 0 ? (
          <p className="text-dim">No se reconoció ningún instrumento con claridad.</p>
        ) : (
          <>
            {heard.choices.length > 0 && (
              <p className="flex items-center gap-1.5 text-dim">
                <AudioLines size={16} aria-hidden /> Se oye en la canción. Puede haber otros que no se
                reconocieron.
              </p>
            )}
            {heard.rest && (
              <p className="mt-2 flex items-start gap-2 rounded-md bg-raised px-3 py-2">
                <Info size={16} aria-hidden className="mt-0.5 flex-none text-other" />
                <span>
                  También parece que hay {heard.rest}. No se puede separar en su propia pista: irá en{" "}
                  {stemStyle(REST).label}.
                </span>
              </p>
            )}
          </>
        )}
      </div>
      <p className="mt-2 max-w-xl text-sm text-dim">
        {value.length === 0
          ? "Elige al menos una pista."
          : `Todo lo demás irá junto en ${stemStyle(REST).label}${
              rest.length ? `: ${rest.join(", ")} y otros instrumentos` : ""
            }.`}
        {value.includes("piano") && " Teclado es experimental y puede colarse otro instrumento."}
      </p>
    </div>
  );
}

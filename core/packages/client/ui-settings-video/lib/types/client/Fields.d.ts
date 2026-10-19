/** Numeric input keeps incomplete typing local and commits only valid values. */
export declare function NumberField({ label, value, min, max, step, unit, invalid, disabled, sliderStep, onChange }: {
    label: string;
    value: number;
    min: number;
    max: number;
    step?: number | 'any';
    unit: string;
    invalid: string;
    disabled?: boolean;
    sliderStep?: number;
    onChange: (value: number) => void;
}): import("react").JSX.Element;
/** Contiguous choice groups use headings so the shared menu can scroll within the viewport. */
export declare function ChoiceField<Value extends string>({ label, value, options, disabled, listClassName, onOpen, onChange }: {
    label: string;
    value: Value;
    options: readonly {
        value: Value;
        label: string;
        disabled?: boolean;
        group?: string;
    }[];
    disabled?: boolean;
    listClassName?: string | undefined;
    onOpen?: (() => void) | undefined;
    onChange: (value: Value) => void;
}): import("react").JSX.Element;
/** Color swatches affect renderer parameters, never a CSS imitation of the output. */
export declare function ColorField({ label, value, disabled, onChange }: {
    label: string;
    value: string;
    disabled?: boolean;
    onChange: (value: string) => void;
}): import("react").JSX.Element;
/** Native radio segments keep a field choice distinct from navigation tabs. */
export declare function SegmentedField<Value extends string>({ label, value, options, disabled, onChange }: {
    label: string;
    value: Value;
    options: readonly {
        value: Value;
        label: string;
    }[];
    disabled: boolean;
    onChange: (value: Value) => void;
}): import("react").JSX.Element;
//# sourceMappingURL=Fields.d.ts.map
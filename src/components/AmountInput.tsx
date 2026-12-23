import { forwardRef, type InputHTMLAttributes } from "react";
import { decimalAmountText, wholeAmountText } from "../utils/amountText";

interface AmountInputProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "value" | "onChange" | "maxLength"> {
  value: string;
  onValueChange: (value: string) => void;
  maxLength?: number;
  /** Allow a decimal point (USDB). Sats are whole numbers. */
  decimal?: boolean;
}

/**
 * The field for every amount of money. It's a text field with a number pad,
 * not type="number": number fields change their value on mouse wheel, trackpad
 * swipe and arrow keys, which makes it easy to send the wrong amount.
 */
const AmountInput = forwardRef<HTMLInputElement, AmountInputProps>(function AmountInput(
  { value, onValueChange, maxLength = 6, decimal = false, ...rest },
  ref,
) {
  const clean = decimal ? decimalAmountText : wholeAmountText;
  return (
    <input
      autoComplete="off"
      {...rest}
      ref={ref}
      type="text"
      inputMode={decimal ? "decimal" : "numeric"}
      value={value}
      onChange={(event) => onValueChange(clean(event.target.value, maxLength))}
    />
  );
});

export default AmountInput;

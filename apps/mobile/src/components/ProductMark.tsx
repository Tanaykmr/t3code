import { PRODUCT_NAME } from "@t3tools/shared/productBrand";
import type { ColorValue } from "react-native";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";

const ThemedPath = withUniwind(Path);

export function ProductMark(props: {
  readonly height: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
}) {
  return (
    <Svg
      accessibilityLabel={PRODUCT_NAME}
      height={props.height}
      width={props.height}
      viewBox="0 0 64 64"
    >
      <ThemedPath
        d="M32 5 55 18.25V27.5L32 14.25 18 22.25V38L9 32.75V18.25ZM32 59 9 45.75V36.5L32 49.75 46 41.75V26L55 31.25V45.75Z"
        color={props.color}
        colorClassName={props.colorClassName}
        fill="currentColor"
      />
    </Svg>
  );
}

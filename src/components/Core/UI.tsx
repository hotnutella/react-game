import React, { createContext, useContext } from 'react';

/** All coordinates are logical canvas pixels, relative to the nearest Panel or Stack. */
export interface UIPositionProps {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  alpha?: number;
  visible?: boolean;
}

export interface TextProps extends UIPositionProps {
  text: string;
  color?: string;
  fontSize?: number;
  fontFamily?: string;
  fontWeight?: string | number;
  /** Distance between baselines in logical pixels. Defaults to fontSize * 1.4. */
  lineHeight?: number;
  align?: 'left' | 'center' | 'right';
}

export interface PanelProps extends UIPositionProps {
  width: number;
  height: number;
  fill?: string;
  borderColor?: string;
  borderWidth?: number;
  radius?: number;
  children?: React.ReactNode;
}

export interface ButtonProps extends Omit<PanelProps, 'children'> {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  color?: string;
  disabledColor?: string;
  hoverFill?: string;
  pressedFill?: string;
  disabledFill?: string;
  fontSize?: number;
  fontFamily?: string;
  fontWeight?: string | number;
}

export interface StackProps extends UIPositionProps {
  direction?: 'row' | 'column';
  gap?: number;
  children?: React.ReactNode;
}

interface UIOrigin { x: number; y: number; alpha: number; visible: boolean }
const Origin = createContext<UIOrigin>({ x: 0, y: 0, alpha: 1, visible: true });

export function useUIPosition(props: UIPositionProps): UIOrigin {
  const origin = useContext(Origin);
  return {
    x: origin.x + (props.x ?? 0),
    y: origin.y + (props.y ?? 0),
    alpha: origin.alpha * (props.alpha ?? 1),
    visible: origin.visible && (props.visible ?? true),
  };
}

/** Canvas text with word wrapping and optional height clipping. */
export function Text(props: TextProps): React.ReactElement {
  return React.createElement('text', { ...props, ...useUIPosition(props) });
}

/** A background panel whose children use local coordinates; children are not clipped. */
export function Panel({ children, ...props }: PanelProps): React.ReactElement {
  const position = useUIPosition(props);
  return React.createElement(React.Fragment, null,
    React.createElement('panel', { ...props, ...position }),
    React.createElement(Origin.Provider, { value: position }, children));
}

/** Activates once on a primary-pointer release inside the same button, without a drag. */
export function Button(props: ButtonProps): React.ReactElement {
  return React.createElement('button', { ...props, ...useUIPosition(props) });
}

/**
 * Positions direct children using their explicit height (column) or width (row).
 * Custom child components must pass their x/y and size props to UI primitives.
 * Stack does not measure text, distribute free space, wrap rows, or clip children.
 */
export function Stack({ children, direction = 'column', gap = 0, ...props }: StackProps): React.ReactElement {
  const origin = useUIPosition(props);
  let offset = 0;
  const items = React.Children.toArray(children).map(child => {
    if (!React.isValidElement<UIPositionProps>(child)) {
      throw new Error('Stack children must be elements with explicit layout dimensions.');
    }
    const extent = direction === 'row' ? child.props.width : child.props.height;
    if (extent === undefined || !Number.isFinite(extent) || extent < 0) {
      throw new Error(`Stack children require a non-negative ${direction === 'row' ? 'width' : 'height'}.`);
    }
    const position = {
      ...origin,
      x: origin.x + (direction === 'row' ? offset : 0),
      y: origin.y + (direction === 'column' ? offset : 0),
    };
    offset += extent + gap;
    return React.createElement(Origin.Provider, { key: child.key, value: position }, child);
  });
  return React.createElement(React.Fragment, null, items);
}

import icon32Svg from '../../assets/brand/icon-32.svg';
import markOnDarkSvg from '../../assets/brand/mark-on-dark.svg';
import markOnLightSvg from '../../assets/brand/mark-on-light.svg';
import logoHorizontalOnDarkSvg from '../../assets/brand/logo-horizontal-on-dark.svg';
import logoHorizontalOnLightSvg from '../../assets/brand/logo-horizontal-on-light.svg';

export interface BrandMarkProps {
  size?: number;
  variant?: 'icon' | 'mark' | 'on-dark';
  className?: string;
  alt?: string;
}

/**
 * QY Player 品牌图形标志：
 * - <40px 或显式 variant="icon" 时使用苹果磨砂白渐变微图标 icon-32.svg，保证小尺寸清晰度；
 * - ≥40px 或 variant="mark" 时自动随明暗主题切换 mark-on-light / mark-on-dark；
 * - variant="on-dark" 固定用于深色插画/深色容器内。
 */
export function BrandMark({
  size = 24,
  variant,
  className = '',
  alt = '',
}: BrandMarkProps) {
  const mode = variant ?? (size < 40 ? 'icon' : 'mark');

  if (mode === 'icon') {
    return (
      <img
        src={icon32Svg}
        width={size}
        height={size}
        alt={alt}
        draggable={false}
        className={`block select-none flex-shrink-0 ring-1 ring-black/10 dark:ring-white/10 ${className}`}
        style={{ width: size, height: size }}
      />
    );
  }

  if (mode === 'on-dark') {
    return (
      <img
        src={markOnDarkSvg}
        width={size}
        height={size}
        alt={alt}
        draggable={false}
        className={`block select-none flex-shrink-0 ${className}`}
        style={{ width: size, height: size }}
      />
    );
  }

  return (
    <>
      <img
        src={markOnLightSvg}
        width={size}
        height={size}
        alt={alt}
        draggable={false}
        className={`block dark:hidden select-none flex-shrink-0 ${className}`}
        style={{ width: size, height: size }}
      />
      <img
        src={markOnDarkSvg}
        width={size}
        height={size}
        alt={alt}
        draggable={false}
        className={`hidden dark:block select-none flex-shrink-0 ${className}`}
        style={{ width: size, height: size }}
      />
    </>
  );
}

export interface BrandLogoProps {
  height?: number;
  className?: string;
  alt?: string;
}

/** 横版完整品牌组合（自动适配明暗主题，等比缩放不拉伸）。 */
export function BrandLogo({
  height = 24,
  className = '',
  alt = 'QY Player',
}: BrandLogoProps) {
  return (
    <>
      <img
        src={logoHorizontalOnLightSvg}
        alt={alt}
        draggable={false}
        className={`block dark:hidden w-auto select-none ${className}`}
        style={{ height }}
      />
      <img
        src={logoHorizontalOnDarkSvg}
        alt={alt}
        draggable={false}
        className={`hidden dark:block w-auto select-none ${className}`}
        style={{ height }}
      />
    </>
  );
}

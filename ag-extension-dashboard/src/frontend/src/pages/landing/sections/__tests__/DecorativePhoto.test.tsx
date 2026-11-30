import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { DecorativePhoto } from '../DecorativePhoto';

describe('a backdrop photo', () => {
  it('gives phones the 640 copy and wider screens the choice by width, with no text alternative', () => {
    const { container } = render(
      <DecorativePhoto src="/images/landing/hero-aerial.webp" width={1376} height={768} className="w-full h-full" />,
    );
    const picture = container.querySelector('picture');
    expect(picture).toHaveClass('contents');
    expect(container.querySelector('source')).toHaveAttribute('media', '(max-width: 767px)');
    expect(container.querySelector('source')).toHaveAttribute('srcset', '/images/landing/hero-aerial-640.webp');
    const img = container.querySelector('img');
    expect(img).toHaveAttribute('alt', '');
    expect(img).toHaveAttribute('sizes', '100vw');
    expect(img).toHaveAttribute('loading', 'lazy');
    expect(img?.getAttribute('srcset')).toContain('/images/landing/hero-aerial-1024.webp 1024w');
  });

  it('keeps a photo no wider than the phone copy as it is', () => {
    const { container } = render(<DecorativePhoto src="/images/landing/small.webp" width={600} height={400} className="" loading="eager" />);
    expect(container.querySelector('source')).toHaveAttribute('srcset', '/images/landing/small.webp');
    expect(container.querySelector('img')).toHaveAttribute('loading', 'eager');
  });
});

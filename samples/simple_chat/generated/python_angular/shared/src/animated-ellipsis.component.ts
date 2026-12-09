import {ChangeDetectionStrategy, Component} from '@angular/core';

/**
 * Dots that cycle from one to three, showing that more is still coming.
 *
 * Hidden dots keep their space, so the row does not twitch as the count
 * changes.
 */
@Component({
  selector: 'app-animated-ellipsis',
  template: `<span class="dot"></span><span class="dot"></span><span class="dot"></span>`,
  styles: `
    :host {
      display: inline-flex;
      padding: 3px;
    }
    .dot {
      width: 10px;
      height: 10px;
      margin: 3px;
      border-radius: 50%;
      background: var(--on-surface-variant, #666);
      animation: 1.2s steps(1, end) infinite;
    }
    .dot:nth-child(2) {
      animation-name: second;
    }
    .dot:nth-child(3) {
      animation-name: third;
    }
    @keyframes second {
      0% {
        opacity: 0;
      }
      33.3% {
        opacity: 1;
      }
    }
    @keyframes third {
      0% {
        opacity: 0;
      }
      66.6% {
        opacity: 1;
      }
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AnimatedEllipsisComponent {}

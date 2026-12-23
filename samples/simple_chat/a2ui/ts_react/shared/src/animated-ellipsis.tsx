/*
 * Copyright 2024 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/**
 * Dots that cycle from one to three, showing that more is still coming.
 *
 * Drawn as circles rather than text, because a period is a small glyph even
 * in a large font. The cycle, 1200 ms long, is a CSS animation in
 * `styles.css`: hidden dots keep their space, so the row does not twitch as
 * the count changes.
 */
export function AnimatedEllipsis({dotSize = 10}: {dotSize?: number}) {
  const style = {width: dotSize, height: dotSize, margin: dotSize / 3};
  return (
    <span className="animated-ellipsis" role="img" aria-label="Thinking">
      <span className="animated-ellipsis-dot" style={style} />
      <span className="animated-ellipsis-dot" style={style} />
      <span className="animated-ellipsis-dot" style={style} />
    </span>
  );
}

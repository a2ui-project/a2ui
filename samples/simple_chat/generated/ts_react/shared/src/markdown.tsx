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

import {renderMarkdown} from '@a2ui/markdown-it';
import {useEffect, useState} from 'react';

export interface MarkdownProps {
  /** The Markdown to show. */
  text: string;
  className?: string;
}

/**
 * Markdown rendered as formatted text, with the HTML sanitized.
 *
 * Rendering is asynchronous, so the previous HTML stays on screen until the
 * new one is ready, and a text that streams in never flashes empty.
 */
export function Markdown({text, className}: MarkdownProps) {
  const [html, setHtml] = useState('');
  useEffect(() => {
    let current = true;
    renderMarkdown(text).then(rendered => {
      if (current) setHtml(rendered);
    });
    return () => {
      current = false;
    };
  }, [text]);
  return (
    <div
      className={className ? `markdown ${className}` : 'markdown'}
      dangerouslySetInnerHTML={{__html: html}}
    />
  );
}

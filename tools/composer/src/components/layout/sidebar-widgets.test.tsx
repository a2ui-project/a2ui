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

import type {ComponentProps, ReactNode} from 'react';
import {describe, it, expect, vi, beforeEach} from 'vitest';
import {render, screen, fireEvent} from '@testing-library/react';
import {SidebarWidgets} from './sidebar-widgets';
import {useWidgets} from '@/contexts/widgets-context';
import type {Widget} from '@/types/widget';

vi.mock('next/navigation', () => ({
  usePathname: () => '/',
  useRouter: () => ({push: vi.fn()}),
}));

vi.mock('next/link', () => ({
  default: ({children, href, ...props}: ComponentProps<'a'>) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

// Render the menu items in place so the test can reach Rename without driving Radix.
vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({children}: {children?: ReactNode}) => <div>{children}</div>,
  DropdownMenuTrigger: ({children}: {children?: ReactNode}) => <span>{children}</span>,
  DropdownMenuContent: ({children}: {children?: ReactNode}) => <div>{children}</div>,
  DropdownMenuItem: ({children, onClick}: {children?: ReactNode; onClick?: () => void}) => (
    <button type="button" onClick={onClick}>
      {children}
    </button>
  ),
}));

vi.mock('@/contexts/widgets-context', () => ({
  useWidgets: vi.fn(),
}));

const updateWidget = vi.fn();

const widget: Widget = {
  id: 'w1',
  name: 'Weather',
  createdAt: new Date(0),
  updatedAt: new Date(0),
  specVersion: '0.9',
  root: 'root',
  components: [],
  dataStates: [],
};

function startRename() {
  render(<SidebarWidgets />);
  fireEvent.click(screen.getByText('Rename'));
  const input = screen.getByPlaceholderText('Widget name');
  fireEvent.change(input, {target: {value: '날씨 카드'}});
  return input;
}

describe('SidebarWidgets rename', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useWidgets).mockReturnValue({
      widgets: [widget],
      loading: false,
      addWidget: vi.fn(),
      updateWidget,
      removeWidget: vi.fn(),
      getWidget: vi.fn(),
    });
  });

  it('renames on Enter', () => {
    const input = startRename();
    fireEvent.keyDown(input, {key: 'Enter'});
    expect(updateWidget).toHaveBeenCalledWith('w1', {name: '날씨 카드'});
    expect(screen.queryByPlaceholderText('Widget name')).not.toBeInTheDocument();
  });

  it('reverts on Escape', () => {
    const input = startRename();
    fireEvent.keyDown(input, {key: 'Escape'});
    expect(updateWidget).not.toHaveBeenCalled();
    expect(screen.queryByPlaceholderText('Widget name')).not.toBeInTheDocument();
    expect(screen.getByText('Weather')).toBeInTheDocument();
  });

  it('leaves an Enter that confirms an IME composition to the IME', () => {
    const input = startRename();
    fireEvent.keyDown(input, {key: 'Enter', isComposing: true});
    expect(updateWidget).not.toHaveBeenCalled();
    expect(input).toHaveValue('날씨 카드');
  });

  it('leaves an Escape that cancels an IME composition to the IME', () => {
    const input = startRename();
    fireEvent.keyDown(input, {key: 'Escape', isComposing: true});
    expect(input).toBeInTheDocument();
    expect(input).toHaveValue('날씨 카드');
  });

  it('leaves an Enter reported with keyCode 229 to the IME', () => {
    // Safari fires the confirming keydown after compositionend, with keyCode 229.
    const input = startRename();
    fireEvent.keyDown(input, {key: 'Enter', keyCode: 229});
    expect(updateWidget).not.toHaveBeenCalled();
    expect(input).toHaveValue('날씨 카드');
  });
});

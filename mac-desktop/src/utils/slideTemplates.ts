import type { SlideElement, SlideItem } from '../types';

export interface SlideTemplate {
  id: string;
  name: string;
  description: string;
  isCustom?: boolean;
  buildSlides: () => SlideItem[];
}

function elId(): string {
  return `el_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function slideId(): string {
  return `slide_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function cloneElements(elements: SlideElement[]): SlideElement[] {
  return elements.map((el) => ({
    ...el,
    id: elId(),
    rows: el.rows ? el.rows.map((r) => [...r]) : undefined,
  }));
}

const CUSTOM_TEMPLATES_KEY = 'notesync_custom_slide_templates_v1';

interface StoredCustomTemplate {
  id: string;
  name: string;
  slides: SlideItem[];
}

export function loadCustomSlideTemplates(): SlideTemplate[] {
  try {
    const raw = localStorage.getItem(CUSTOM_TEMPLATES_KEY);
    if (!raw) return [];
    const list = JSON.parse(raw) as StoredCustomTemplate[];
    if (!Array.isArray(list)) return [];
    return list.map((item) => ({
      id: item.id,
      name: item.name,
      description: `${item.slides.length} slides (Custom)`,
      isCustom: true,
      buildSlides: () =>
        item.slides.map((s) => ({
          ...s,
          id: slideId(),
          elements: cloneElements(s.elements || []),
        })),
    }));
  } catch {
    return [];
  }
}

export function saveCustomSlideTemplate(name: string, slides: SlideItem[]): void {
  const trimmed = name.trim();
  if (!trimmed || slides.length === 0) return;
  try {
    const raw = localStorage.getItem(CUSTOM_TEMPLATES_KEY);
    const existing: StoredCustomTemplate[] = raw ? JSON.parse(raw) : [];
    const next: StoredCustomTemplate = {
      id: `tpl_${Date.now()}`,
      name: trimmed,
      slides: slides.map((s) => ({
        ...s,
        id: slideId(),
        elements: cloneElements(s.elements || []),
      })),
    };
    localStorage.setItem(CUSTOM_TEMPLATES_KEY, JSON.stringify([...existing, next]));
  } catch {
    // Ignore storage errors
  }
}

export function deleteCustomSlideTemplate(id: string): void {
  try {
    const raw = localStorage.getItem(CUSTOM_TEMPLATES_KEY);
    const existing: StoredCustomTemplate[] = raw ? JSON.parse(raw) : [];
    const filtered = existing.filter((t) => t.id !== id);
    localStorage.setItem(CUSTOM_TEMPLATES_KEY, JSON.stringify(filtered));
  } catch {
    // Ignore
  }
}

export const BUILTIN_SLIDE_TEMPLATES: SlideTemplate[] = [
  {
    id: 'field_trial',
    name: 'Field Trial & Line Testing Report',
    description: '4 slides: Title, Objectives, Results + Photo, Action Plan Table',
    buildSlides: () => [
      {
        id: slideId(),
        layout: 'title',
        bgColor: '#FFFFFF',
        accentColor: '#F59E0B',
        elements: [
          {
            id: elId(),
            kind: 'text',
            x: 10,
            y: 26,
            w: 80,
            h: 22,
            text: 'LINE TESTING & TRIAL REPORT',
            fontSize: 28,
            bold: true,
            align: 'center',
            color: '#0F172A',
          },
          {
            id: elId(),
            kind: 'text',
            x: 15,
            y: 52,
            w: 70,
            h: 18,
            text: 'Line / Product: ...\nDate: ...  |  Prepared by: ...',
            fontSize: 14,
            align: 'center',
            color: '#475569',
          },
        ],
      },
      {
        id: slideId(),
        layout: 'content',
        bgColor: '#FFFFFF',
        accentColor: '#F59E0B',
        elements: [
          {
            id: elId(),
            kind: 'text',
            x: 5,
            y: 6,
            w: 90,
            h: 11,
            text: '1. Objectives & Test Scope',
            fontSize: 20,
            bold: true,
            color: '#0F172A',
          },
          {
            id: elId(),
            kind: 'text',
            x: 5,
            y: 20,
            w: 90,
            h: 70,
            text: '• Objective: ...\n• Line / Equipment: ...\n• Test Conditions / Recipe: ...\n• Target Criteria: ...',
            fontSize: 14,
            color: '#1E293B',
            fillColor: '#F8FAFC',
            borderColor: '#E2E8F0',
          },
        ],
      },
      {
        id: slideId(),
        layout: 'two_column',
        bgColor: '#FFFFFF',
        accentColor: '#F59E0B',
        elements: [
          {
            id: elId(),
            kind: 'text',
            x: 5,
            y: 6,
            w: 90,
            h: 11,
            text: '2. Test Results & Observations',
            fontSize: 20,
            bold: true,
            color: '#0F172A',
          },
          {
            id: elId(),
            kind: 'text',
            x: 5,
            y: 20,
            w: 44,
            h: 70,
            text: 'Key Observations:\n• ...\n• ...\n\nMeasurements:\n• ...',
            fontSize: 14,
            color: '#1E293B',
            fillColor: '#F8FAFC',
            borderColor: '#E2E8F0',
          },
          {
            id: elId(),
            kind: 'text',
            x: 52,
            y: 20,
            w: 43,
            h: 70,
            text: '(Paste Cmd+V or Insert → photo here)',
            fontSize: 13,
            align: 'center',
            color: '#64748B',
            fillColor: '#FFFBEB',
            borderColor: '#FDE68A',
          },
        ],
      },
      {
        id: slideId(),
        layout: 'table',
        bgColor: '#FFFFFF',
        accentColor: '#F59E0B',
        elements: [
          {
            id: elId(),
            kind: 'text',
            x: 5,
            y: 6,
            w: 90,
            h: 11,
            text: '3. Conclusion & Action Plan',
            fontSize: 20,
            bold: true,
            color: '#0F172A',
          },
          {
            id: elId(),
            kind: 'table',
            x: 5,
            y: 20,
            w: 90,
            h: 70,
            fontSize: 12,
            rows: [
              ['No.', 'Issue / Finding', 'Action / Countermeasure', 'PIC', 'Due Date'],
              ['1', '', '', '', ''],
              ['2', '', '', '', ''],
              ['3', '', '', '', ''],
            ],
          },
        ],
      },
    ],
  },
  {
    id: 'processing_review',
    name: 'Processing Review / Technical Audit',
    description: '3 slides: Title, Parameters Checklist Table, Photo Evidence',
    buildSlides: () => [
      {
        id: slideId(),
        layout: 'title',
        bgColor: '#F8FAFC',
        accentColor: '#2563EB',
        elements: [
          {
            id: elId(),
            kind: 'text',
            x: 10,
            y: 28,
            w: 80,
            h: 20,
            text: 'PROCESSING REVIEW',
            fontSize: 28,
            bold: true,
            align: 'center',
            color: '#0F172A',
          },
          {
            id: elId(),
            kind: 'text',
            x: 15,
            y: 52,
            w: 70,
            h: 16,
            text: 'Line / Product: ...  |  Review Date: ...',
            fontSize: 15,
            align: 'center',
            color: '#334155',
          },
        ],
      },
      {
        id: slideId(),
        layout: 'table',
        bgColor: '#FFFFFF',
        accentColor: '#2563EB',
        elements: [
          {
            id: elId(),
            kind: 'text',
            x: 5,
            y: 6,
            w: 90,
            h: 11,
            text: '1. Process Parameters Review',
            fontSize: 20,
            bold: true,
            color: '#0F172A',
          },
          {
            id: elId(),
            kind: 'table',
            x: 5,
            y: 20,
            w: 90,
            h: 70,
            fontSize: 12,
            rows: [
              ['Process Step', 'Standard', 'Actual', 'Status (OK/NG)', 'Remarks'],
              ['Mixing', '', '', '', ''],
              ['Cooking / Forming', '', '', '', ''],
              ['Packaging', '', '', '', ''],
            ],
          },
        ],
      },
      {
        id: slideId(),
        layout: 'two_column',
        bgColor: '#FFFFFF',
        accentColor: '#2563EB',
        elements: [
          {
            id: elId(),
            kind: 'text',
            x: 5,
            y: 6,
            w: 90,
            h: 11,
            text: '2. Evidence & Recommendations',
            fontSize: 20,
            bold: true,
            color: '#0F172A',
          },
          {
            id: elId(),
            kind: 'text',
            x: 5,
            y: 20,
            w: 44,
            h: 70,
            text: 'Findings:\n• ...\n\nRecommendations:\n• ...',
            fontSize: 14,
            color: '#1E293B',
            fillColor: '#EFF6FF',
            borderColor: '#BFDBFE',
          },
          {
            id: elId(),
            kind: 'text',
            x: 52,
            y: 20,
            w: 43,
            h: 70,
            text: '(Paste Cmd+V or Insert → photo here)',
            fontSize: 13,
            align: 'center',
            color: '#64748B',
            fillColor: '#F8FAFC',
            borderColor: '#E2E8F0',
          },
        ],
      },
    ],
  },
  {
    id: 'weekly_schedule',
    name: 'Testing Schedule & Weekly Summary',
    description: '3 slides: Title, Highlights, Schedule Table',
    buildSlides: () => [
      {
        id: slideId(),
        layout: 'title',
        bgColor: '#FFFFFF',
        accentColor: '#059669',
        elements: [
          {
            id: elId(),
            kind: 'text',
            x: 10,
            y: 28,
            w: 80,
            h: 20,
            text: 'TESTING SCHEDULE & SUMMARY',
            fontSize: 26,
            bold: true,
            align: 'center',
            color: '#0F172A',
          },
          {
            id: elId(),
            kind: 'text',
            x: 15,
            y: 52,
            w: 70,
            h: 16,
            text: 'Week: ...  |  Department: ...',
            fontSize: 15,
            align: 'center',
            color: '#475569',
          },
        ],
      },
      {
        id: slideId(),
        layout: 'content',
        bgColor: '#FFFFFF',
        accentColor: '#059669',
        elements: [
          {
            id: elId(),
            kind: 'text',
            x: 5,
            y: 6,
            w: 90,
            h: 11,
            text: '1. Key Highlights',
            fontSize: 20,
            bold: true,
            color: '#0F172A',
          },
          {
            id: elId(),
            kind: 'text',
            x: 5,
            y: 20,
            w: 90,
            h: 70,
            text: '• Completed: ...\n• In Progress: ...\n• Pending / Blockers: ...',
            fontSize: 14,
            color: '#1E293B',
            fillColor: '#F0FDF4',
            borderColor: '#BBF7D0',
          },
        ],
      },
      {
        id: slideId(),
        layout: 'table',
        bgColor: '#FFFFFF',
        accentColor: '#059669',
        elements: [
          {
            id: elId(),
            kind: 'text',
            x: 5,
            y: 6,
            w: 90,
            h: 11,
            text: '2. Testing Schedule',
            fontSize: 20,
            bold: true,
            color: '#0F172A',
          },
          {
            id: elId(),
            kind: 'table',
            x: 5,
            y: 20,
            w: 90,
            h: 70,
            fontSize: 12,
            rows: [
              ['Date', 'Line / Item', 'Test Activity', 'PIC', 'Status'],
              ['', '', '', '', ''],
              ['', '', '', '', ''],
              ['', '', '', '', ''],
            ],
          },
        ],
      },
    ],
  },
];

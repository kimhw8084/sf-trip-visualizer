# Fieldtrip design system

Fieldtrip uses a neutral, monochrome Nova foundation. Color identifies a day or a meaningful state; labels and shape always carry the meaning too. Screens should feel like a working travel instrument, with the route and the next decision taking priority over decoration.

## Type and density

The compact type scale is shared across desktop and mobile:

| Token | Size | Use |
| --- | ---: | --- |
| `--ft-type-micro` | 10px | Secondary map metadata, counts, and evidence freshness |
| `--ft-type-caption` | 11px | Form labels, itinerary times, route details, and supporting copy |
| `--ft-type-control` | 12px | Inputs, compact controls, and utility text |

Body copy starts at 13px. Keep titles distinct through weight, spacing, and size rather than shrinking their surrounding information. Text below 10px is reserved for non-reading decoration such as dot dimensions, never for user-facing labels or evidence.

Trip names in the plan heading may use two lines before truncating. On mobile, keep the Fieldtrip mark as the home affordance and let the trip selector take the available header width. Keep privacy and saved/offline state visible where it informs the current workflow; on narrow mobile headers, the steady-state local-save label yields space to the trip name and controls, while saving and offline states remain visible.

## Itinerary sequence

The day plan is one connected sequence. Activities use flat rows and hairline separators; route transitions sit on a continuous inset rule. A selected row gets a quiet surface and a high-contrast leading rule. Skipped items recede without disappearing. Avoid wrapping every stop and leg in its own rounded container.

Actions remain available in the row, with a 40px mobile target. Today actions use at least 44px. Map scope and provider controls keep a 34px minimum on touch layouts. Mobile text-entry fields use 16px type and 44px height to avoid Safari focus zoom and improve touch accuracy. The sheet grip has a 24px touch area. Keyboard focus stays visible, and selected state is not conveyed by color alone.

Booking and cost totals use compact rules and inline empty states; reserve bordered cards for information that benefits from grouping or emphasis. Do not leave large placeholder blocks between empty sections. Mobile Bookings opens as a draggable mid-height sheet, dismisses map chrome that the sheet would obscure, and supports keyboard expansion; Today remains full-height for one-handed execution.

## Feedback and motion

Successful changes announce through a short, non-blocking status message. It cannot intercept pointer input and clears after 2.3 seconds. Transitions are brief and state driven; reduced-motion preferences remove them. Empty, loading, unknown, stale, and offline states explain the next useful action without implying data that has not been verified.

## Regression evidence

`tests/e2e/workflows.spec.ts` checks the type scale, route continuity, title legibility, flat row treatment, touch target dimensions, mobile header overflow, and keyboard sheet resizing. Playwright screenshot baselines cover the synthetic plan, selected keyboard-focused stop, mobile map-point editor, booking list, and booking form. Keep test fixtures synthetic. Never place a private itinerary, booking, photo, or coordinate in committed screenshots or visual baselines.

# Design and ownership

Still puts reading before decoration. It uses large body text, bounded measures, visible keyboard focus, responsive headings, flat color and natural flow. The compact home is a layout option rather than a fixed-height promise. Short windows and mobile devices scroll normally. Service offers use open columns with aligned rows; home offers use simple surface cards. Theme preference is optional and works when storage is unavailable.

The package owns reusable document, navigation and page composition plus design tokens and responsive styles. A consumer owns identity, content, routes, metadata, prices, assets, fonts and any contact/offline integrations. The starter is a complete independent example of the same API. Its neutral copy is demonstration content, not a commercial offer or a working form.

Fonts in the starter are optional self-hosted IBM Plex examples under their own OFL notices. The package has no font or icon assets. Theme controls can use neutral text or a consumer-provided slot. Do not copy another consumer's private assets or configuration into this repository.

Page and ServicePage main elements use `tabindex=-1` so skip navigation transfers keyboard focus into content without adding an extra tab stop. The document reserves 10px at the lower edge when scrolling to keep the full action outline visible. Keyboard qualification checks focus at the destination and continues to the first content action.

At wide desktop widths, the header reserves 8px above and below its contents for the 3px focus outline and 5px offset. Its 88px minimum height stays unchanged at ordinary text size; enlarged navigation text can grow the header naturally. Existing tablet and mobile padding remains in effect. Browser qualification uses native Tab order, full outline bounds, ordinary and doubled root text, both themes and responsive boundaries.

ServiceOffer accepts `class=offer` to reuse the home card surface, accent border and padding while ServiceColumns retains aligned price rows and mobile stacking. The starter demonstrates this composition on both service detail pages. Shared action spacing keeps a 12px label/arrow gap with the existing 14px by 22px padding.

`ServiceColumns class="service-dividers"` adds optional faint, fading dotted separators with 72px desktop gutters. At 760px and below separators become horizontal. The class is opt-in; plain columns and `ServiceOffer class="offer"` composition remain unchanged. Separators are static CSS with no pointer events, filter or animation.

Long words in content, actions, brands and navigation can wrap within their own boxes. At tablet widths the three-card layout trims its side padding before wrapping a price mid-word. Above the 760px mobile breakpoint, ordinary offer grids also respond to the available space relative to the reader’s text size. Three columns stack when each card has less than 10rem for its price after padding and gutters. Two columns stack below 26rem of available width. The opt-in divider layout retains its own spacing and breakpoint.

// The pane-area matrix (#4864): one to four panes, and one zoomed.
// The rule and the table are in support/pane_footer_matrix.dart.
import 'support/pane_footer_matrix.dart';

void main() => footerMatrix(const [
  '1 pane',
  '2 stacked',
  '2 side by side',
  '2x2',
  'zoomed',
]);

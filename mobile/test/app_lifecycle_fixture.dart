import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/state/app_state.dart';

/// Moves the app's lifecycle to [to] as Flutter reports a change: one state at a time, into a
/// pocket through `inactive` and `hidden` and back the same way. Needs the test binding.
void lifecycleTo(AppLifecycleState to) {
  const order = [
    AppLifecycleState.resumed,
    AppLifecycleState.inactive,
    AppLifecycleState.hidden,
    AppLifecycleState.paused,
  ];
  final binding = TestWidgetsFlutterBinding.instance;
  var at = order.indexOf(binding.lifecycleState ?? AppLifecycleState.resumed);
  final end = order.indexOf(to);
  while (at != end) {
    at += at < end ? 1 : -1;
    binding.handleAppLifecycleStateChanged(order[at]);
  }
}

/// What `PhoneShell` does with the app's lifecycle (`lib/phone/phone_shell.dart`), and only while
/// the app is signed in: `RootShell` shows the shell then alone.
class ShellLifecycle with WidgetsBindingObserver {
  ShellLifecycle(this.app) {
    app.addListener(_follow);
    _follow();
  }

  final AppNotifier app;
  bool _up = false;

  void _follow() {
    final up = app.status == AppStatus.authenticated;
    if (up == _up) return;
    _up = up;
    if (up) {
      WidgetsBinding.instance.addObserver(this);
    } else {
      WidgetsBinding.instance.removeObserver(this);
    }
  }

  void dispose() {
    app.removeListener(_follow);
    if (_up) WidgetsBinding.instance.removeObserver(this);
    _up = false;
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    switch (state) {
      case AppLifecycleState.inactive:
        app.handleAppInactive();
      case AppLifecycleState.paused:
        app.handleAppPaused();
      case AppLifecycleState.resumed:
        app.handleAppResumed();
      case AppLifecycleState.hidden:
      case AppLifecycleState.detached:
        break;
    }
  }
}

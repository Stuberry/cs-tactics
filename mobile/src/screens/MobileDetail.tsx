import { Component, type ReactNode } from 'react';

type Props = { identity: string; children: ReactNode; onBack: () => void };

// Keep the map and library alive if a single imported card fails to render.
// A different card gets a fresh boundary, so an error cannot strand the user.
export class MobileDetail extends Component<Props, { failed: boolean; identity: string }> {
  override state = { failed: false, identity: this.props.identity };
  static getDerivedStateFromProps(props: Props, state: { identity: string }) {
    return props.identity === state.identity ? null : { identity: props.identity, failed: false };
  }
  static getDerivedStateFromError() { return { failed: true }; }
  override render() {
    return this.state.failed ? (
      <div className="mobile-detail-error" role="alert">
        <strong>暂时无法显示这条详情</strong>
        <button type="button" onClick={this.props.onBack}>返回上一级</button>
      </div>
    ) : this.props.children;
  }
}

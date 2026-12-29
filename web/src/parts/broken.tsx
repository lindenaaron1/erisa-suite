import { Component, type ReactNode } from 'react';
import { Button, Card } from '../ui';

const Words = ({ again }: { readonly again?: () => void }) => (
  <Card title="Something went wrong on this page">
    <div className="es-form" role="alert"><p>The program itself still runs, and nothing you saved is lost.</p><div className="es-row">{again ? <Button variant="brand" onClick={again}>Try again</Button> : null}<a href="/">Go to Home</a></div></div>
  </Card>
);
/** Instead of the whole program, when even its frame cannot be drawn. */
export const BrokenProgram = () => <div className="es-setup"><main><Words /></main></div>;

/** Keeps a fault on one page from emptying the whole window. Going anywhere starts again, also to the same page, and so does "Try again". `at` changes with every step. */
export class PageGuard extends Component<{ readonly at: string; readonly children: ReactNode }, { readonly broken: boolean }> {
  override state = { broken: false };
  static getDerivedStateFromError(): { broken: boolean } { return { broken: true }; }
  override componentDidUpdate(before: { readonly at: string }): void { if (this.state.broken && before.at !== this.props.at) this.setState({ broken: false }); }
  override render(): ReactNode { return this.state.broken ? <Words again={() => this.setState({ broken: false })} /> : this.props.children; }
}

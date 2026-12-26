import type { propertyReport } from './property-report';

type Summary = Omit<NonNullable<ReturnType<typeof propertyReport>>, 'visits'>;

export function publicPropertyCode(code: string) {
  // Only short catalogue references. Omit free text, addresses, links and phone-like numbers.
  return /^[a-z0-9][a-z0-9_-]{0,23}$/i.test(code) && /\d/.test(code) && code.replace(/\D/g, '').length < 7;
}

const printStyles = `
  @page { size: A4; margin: 18mm; }
  body { font: 15px/1.5 system-ui, sans-serif; margin: 28px auto; padding: 0 20px; max-width: 680px; color: #183452; }
  header { border-bottom: 2px solid #166eaf; padding-bottom: 16px; }
  header strong { color: #155990; font-size: 18px; }
  h1 { font-size: 26px; margin: 14px 0 4px; overflow-wrap: anywhere; }
  h2 { font-size: 18px; margin: 28px 0 10px; }
  p { color: #405971; font-size: 14px; margin: 6px 0; }
  dl { margin: 0 0 24px; }
  dl div { display: flex; justify-content: space-between; border-bottom: 1px solid #bbcddd; padding: 10px 0; }
  dd { font-size: 17px; font-weight: 700; }
  @media print { body { padding: 0; margin: 0; } }
`;

/** User gesture only. Never print the CRM itself, even if the browser blocks pop-ups. */
export function printPropertyReport(summary: Summary): boolean {
  if (!publicPropertyCode(summary.code)) return false;
  let popup: Window | null = null;
  try {
    const target = window.open('about:blank', '_blank');
    if (!target || target === window || target.closed || target.document === window.document) return false;
    popup = target;
    target.opener = null;
    const doc = target.document;
    doc.documentElement.lang = 'pt-BR';
    doc.title = `ImobFlow - Imóvel ${summary.code}`;
    function append(parent: HTMLElement, tag: string, value = '') {
      const element = doc.createElement(tag);
      element.textContent = value;
      parent.appendChild(element);
      return element;
    }
    append(doc.head, 'style', printStyles);
    const header = append(doc.body, 'header');
    append(header, 'strong', 'ImobFlow');
    append(header, 'h1', `Relatório do imóvel ${summary.code}`);
    const date = new Date().toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
    append(header, 'p', `Emitido em ${date}. Histórico acumulado até a emissão.`);
    append(doc.body, 'h2', summary.companyWide ? 'Atividade da imobiliária' : 'Atividade da carteira consultada');
    if (!summary.companyWide) append(doc.body, 'p', 'Os números abrangem somente a carteira consultada e podem representar parte da atividade do imóvel.');
    const list = append(doc.body, 'dl');
    const rows: [string, number][] = [
      ['Clientes interessados', summary.interested], ['Visitas realizadas', summary.completed],
      ['Visitas agendadas', summary.scheduled], ['Visitas em andamento', summary.ongoing],
      ['Visitas canceladas', summary.cancelled], ['Ausências', summary.absent], ['Propostas', summary.proposals],
    ];
    for (const [label, count] of rows) {
      const group = append(list, 'div');
      append(group, 'dt', label);
      append(group, 'dd', String(count));
    }
    append(doc.body, 'p', 'Cada cliente vinculado ao imóvel conta uma vez, mesmo que tenha feito várias visitas. O total de propostas exclui rascunhos.');
    target.print();
    return true;
  } catch {
    popup?.close();
    return false;
  }
}

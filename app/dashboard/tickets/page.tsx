import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";

export default function TicketsPage() {
  return (
    <Empty className="m-auto">
      <EmptyHeader>
        <EmptyTitle className="font-heading font-extrabold text-muted-foreground">Select an email</EmptyTitle>
      </EmptyHeader>
    </Empty>
  );
}

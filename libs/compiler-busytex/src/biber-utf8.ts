export const BIBER_PERL_DIR = '/opt/openleaf-perl';
export const BIBER_PERL_MODULE = 'OpenleafXmlUtf8';

export const BIBER_UTF8_MODULE = String.raw`package OpenleafXmlUtf8;
use strict;
use warnings;
use XML::LibXML;
use XML::LibXML::Literal;

sub _chars {
  for (@_) { utf8::decode($_) if defined && !ref && !utf8::is_utf8($_) }
}

my %wrap = (
  'XML::LibXML::Node' => [qw(textContent to_literal string_value nodeValue getData getValue nodeName getName
                             localName getLocalName localname prefix getPrefix namespaceURI getNamespaceURI)],
  'XML::LibXML::Element' => [qw(_getAttribute _getAttributeNS tagName)],
  'XML::LibXML::Attr' => [qw(value getValue name)],
  'XML::LibXML::Text' => [qw(data substringData)],
  'XML::LibXML::Namespace' => [qw(declaredURI declaredPrefix href value nodeValue getData getValue
                                  name nodeName getName localname getLocalName prefix getPrefix getNamespaceURI)],
);
no strict 'refs';
no warnings 'redefine';
for my $pkg (keys %wrap) {
  for my $name (@{ $wrap{$pkg} }) {
    next unless defined &{"$pkg\::$name"};
    my $orig = \&{"$pkg\::$name"};
    *{"$pkg\::$name"} = sub {
      if (wantarray) { my @r = $orig->(@_); _chars(@r); return @r }
      my $r = $orig->(@_); _chars($r); return $r;
    };
  }
}
# XPath string results (findvalue, find) arrive as literals.
my $literal = \&XML::LibXML::Literal::new;
*XML::LibXML::Literal::new = sub { my ($class, @rest) = @_; _chars(@rest); $literal->($class, @rest) };

1;
`;

export const BIBER_PERL_ARGS = [`-I${BIBER_PERL_DIR}`, `-M${BIBER_PERL_MODULE}`];
